"""Exercise the complete CLI with compact real Linux builds and a disposable stopped source."""
import argparse
import contextlib
import io
import json
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import subprocess
import sys
import tarfile
import tempfile

from boot import server_run
from common import DB, digest, encoded, load, lock, publish, require
from source import REC, custody, extract, pair_record


CLI = [sys.executable, "-B", str(Path(__file__).with_name("dual_upgrade.py"))]
TARGET = "a" * 40  # A local rehearsal release identifier.


def run(args, expect=True, **kw):
    cmd = CLI + list(map(str, args))
    result = subprocess.run(cmd, capture_output=True, **kw)
    require((result.returncode == 0) == expect, f"{args[0]} unexpected exit {result.returncode}: {result.stderr!r}")
    return result


def make_custody(root, old, server, bad_ledger=False):
    src, backup = root / "old", root / "stopped-source"
    src.mkdir()
    backup.mkdir()
    (src / "master.key").write_bytes(os.urandom(32))
    server_run(src, old, src / "master.key", 60)
    source_desc = json.loads(subprocess.check_output([old, "maintenance", "schema-info", "--json"]))
    target_desc = json.loads(subprocess.check_output([server, "maintenance", "schema-info", "--json"]))
    source_commit = "d9296f0d178d28807fb388356b714fc8f94007eb"
    assert source_desc["schema_version"] == 64 and target_desc["schema_version"] == 65
    files = {"config/master.key": src / "master.key", "previous-release/nonbiriapi": old}
    small_items = {"config/admin.env": b"NONBIRI_ADMIN_USERNAME=rehearsal\n",
                   "config/nonbiriapi.service": b"[Service]\n",
                   "previous-release/release.env": f"source_commit={source_commit}\nbinary_sha256={digest(old)}\n".encode(),
                   "previous-release/build-info.txt": f"\tbuild\tvcs.revision={source_commit}\n\tbuild\tvcs.modified=false\n".encode()}
    for name, data in small_items.items():
        files[name] = src / Path(name).name
        files[name].write_bytes(data)
    sums = "".join(digest(path) + "  " + Path(name).name + "\n" for name, path in files.items() if name.startswith("previous-release/"))
    files["previous-release/SHA256SUMS"] = src / "SHA256SUMS"
    (src / "SHA256SUMS").write_text(sums)
    # Hold a quiescent fixture connection to retain a nonempty WAL over capture.
    with contextlib.closing(sqlite3.connect(src / DB)) as con:
        con.execute("PRAGMA journal_mode=WAL")
        con.execute("PRAGMA user_version=2")
        if bad_ledger:
            updated = con.execute("UPDATE credit_accounts SET balance_sign=1, balance_mag=? "
                                  "WHERE code='external' AND asset_type='general'", ((1).to_bytes(16, "big"),))
            require(updated.rowcount == 1, "fixture account missing")
            con.commit()
        for name in (DB, DB + "-wal", DB + "-shm"):
            files["database/" + name] = src / name
        require((src / (DB + "-wal")).stat().st_size > 0, "fixture WAL is empty")
        members = {}
        for name, path in files.items():
            s = path.stat()
            members[name] = dict(size=s.st_size, sha256=digest(path), uid=s.st_uid, gid=s.st_gid, mode=stat.S_IMODE(s.st_mode))
        bind = dict(source_commit=source_commit, target_commit=TARGET, snapshot_id=backup.name)
        ctx = dict(bind, kind="v151-release-compressed-source", version=1, members=members,
                   source_schema=source_desc, target_schema=target_desc)
        publish(backup / "context.json", ctx)
        archive = backup / "source.tar.gz"
        with tarfile.open(archive, "w:gz", compresslevel=1) as tar:
            for name in [*files, "deployment.phase", "manifest.json"]:
                if name in files:
                    stream = files[name].open("rb")
                    size = members[name]["size"]
                else:
                    data = b"backup_ready\n" if name == "deployment.phase" else encoded(ctx)
                    stream, size = io.BytesIO(data), len(data)
                with stream:
                    item = tarfile.TarInfo(name)
                    item.mode, item.size = 0o600, size
                    tar.addfile(item, stream)
        src_metadata = dict(bind, context_sha256=digest(backup / "context.json"))
        sealed = dict(src_metadata, kind="release-direct-source-seal-v1",
                      source_members={n: dict(m, mode=stat.S_IFREG | m["mode"]) for n, m in members.items()})
        publish(backup / "source.sealed.json", sealed)
        emitted = dict(src_metadata, kind="release-direct-source-emission-v1", compressor_exit=0, archive_sha256=digest(archive),
                       archive_bytes=archive.stat().st_size, seal_sha256=digest(backup / "source.sealed.json"))
        publish(backup / "source.emitted.json", emitted)
        publish(backup / REC, dict(emitted, kind="release-direct-source-local-custody-v1", members_verified=True,
                                  transport_exit=0, verified=True, disk_reread_sha256=emitted["archive_sha256"],
                                  emission_sha256=digest(backup / "source.emitted.json")))
    return backup


def smoke(root, old, server, converter, resume, compact=False):
    backup = make_custody(root, old, server)
    custody_sha = digest(backup / REC)
    params = ["--custody", backup, "--custody-sha", custody_sha, "--target-commit", TARGET, "--server", server,
              "--server-sha", digest(server), "--converter", converter, "--converter-sha", digest(converter)]
    job, other = root / "job", root / "other"
    pair = root / "staging"
    pair.mkdir()
    context, receipt = custody(backup, custody_sha)
    extract(pair, backup, context, receipt)
    publish(pair / "pair.json", pair_record(pair, context, receipt))
    trusted = digest(pair / "pair.json")
    run(["prepare", job, *params, "--verified-pair", pair], expect=False)
    run(["prepare", job, *params, "--verified-pair", pair, "--pair-sha", "0" * 64], expect=False)
    require(pair.is_dir() and not job.exists(), "invalid receipt consumed the copies")
    run(["prepare", job, *params, "--verified-pair", pair, "--pair-sha", trusted])
    run(["prepare", other, *params])
    require(not pair.exists() and load(job / "job.json")["copies"] == load(job / "pair.json")["copies"],
            "prepared files differ from the receiver's copies")
    print("verified staged copies and fresh extraction including nonempty WAL", flush=True)
    with lock(other, "convert"):
        run(["apply", other], expect=False)
        require(not (other / "apply-intent.json").exists(), "busy apply created a new intent")
    run(["apply", other, "--timeout", "1ns"], expect=False)
    run(["apply", other], expect=False)
    print("interrupted apply retains intent, replay refused", flush=True)
    with subprocess.Popen([*CLI, "check", str(job), *(["--resume-audit"] if resume else [])]) as audit:
        run(["apply", job])
        require(audit.wait(timeout=80) == 0, "full source audit failed")
    run(["apply", job])  # Return the same receipt without applying again.
    run(["seal", job, *(["--compact"] if compact else [])])
    run(["seal", job])
    require(("compact_sha256" in load(job / "candidate.json")) == compact, "wrong candidate selection")
    csha = digest(job / "candidate.json")
    store = root / "received"
    store.mkdir()
    recv = ["receive", store, "--candidate", job / "candidate.json", "--candidate-sha", csha]
    pack = job / "candidate.db.gz"
    run(["receive", job, *recv[2:]], expect=False, input=b"")
    run(recv, expect=False, input=pack.read_bytes()[:1024])
    require(not (store / "received.json").exists(), "truncated receive accepted")
    with pack.open("rb") as wire:
        run(recv, stdin=wire)
    confirm = ["authorize", job, "--received", store / "received.json", "--received-sha", digest(store / "received.json")]
    run(confirm, expect=False)
    run(["boot", job])
    run(["check", other, *(["--resume-audit"] if resume else [])])
    originals = {n: (job / n).read_bytes() for n in ("check.json", "check-stdout.json")}
    for name in originals:
        shutil.copyfile(other / name, job / name)
    run(confirm, expect=False)
    for name, data in originals.items():
        (job / name).write_bytes(data)
    run(confirm)
    authsha = digest(job / "authorization.json")
    gate = ["admit", store, "--authorization", job / "authorization.json", "--authorization-sha", authsha,
            "--job-id", load(job / "job.json")["binding"]["job"], "--custody-sha"]
    stale = gate.copy()
    stale[-2] = load(other / "job.json")["binding"]["job"]
    run([*stale, custody_sha], expect=False)
    run([*gate, "0" * 64], expect=False)
    run([*gate, custody_sha])
    (store / "candidate.db.gz").chmod(0o600)
    with (store / "candidate.db.gz").open("ab") as out:
        out.write(b"x")
    run([*gate, custody_sha], expect=False)
    print("converted once, both sites ready, full receipt accepted; partial transfer, late boot, wrong job/source, changed target rejected", flush=True)
    restored = root / "restored"
    restored.mkdir()
    with tarfile.open(backup / "source.tar.gz", "r:gz") as tar:
        for e in tar:
            if e.name.startswith("database/") or e.name == "config/master.key":
                with tar.extractfile(e) as src, (restored / Path(e.name).name).open("xb") as dst:
                    shutil.copyfileobj(src, dst)
    server_run(restored, old, restored / "master.key", 60)
    print("independently restored original source served both hosts and stopped cleanly", flush=True)

    # A valid SQLite file with an incorrect historical balance can convert.
    # The mandatory full source audit still blocks handoff.
    bad = root / "drift"
    bad.mkdir()
    invalid = make_custody(bad, old, server, bad_ledger=True)
    bad_params = params.copy()
    bad_params[1] = invalid
    bad_params[3] = digest(invalid / REC)
    bj = bad / "job"
    run(["prepare", bj, *bad_params])
    run(["apply", bj])
    run(["seal", bj])
    bad_store = bad / "receiver"
    bad_store.mkdir()
    bc = bj / "candidate.json"
    with (bj / "candidate.db.gz").open("rb") as wire:
        run(["receive", bad_store, "--candidate", bc, "--candidate-sha", digest(bc)], stdin=wire)
    run(["authorize", job, "--received", bad_store / "received.json",
         "--received-sha", digest(bad_store / "received.json")], expect=False)
    run(["check", bj, *(["--resume-audit"] if resume else [])], expect=False)
    require(not (bj / "check.json").exists(), "failed audit released evidence")
    run(["authorize", bj, *confirm[2:]], expect=False)
    print("stored balance drift: real apply converted; real source audit and installation gate refused", flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    for n in ("old", "server", "converter"):
        parser.add_argument("--" + n, type=Path, required=True)
    parser.add_argument("--resume-audit", action="store_true")
    parser.add_argument("--compact", action="store_true")
    a = parser.parse_args()
    with tempfile.TemporaryDirectory() as work:
        smoke(Path(work), a.old.resolve(), a.server.resolve(), a.converter.resolve(), a.resume_audit, a.compact)
