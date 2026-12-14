"""Linux root integration fixture against a reviewed direct-source deployment kit."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import random
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time

import seed


def check(*command, expect=True, input=None):
    result = subprocess.run([str(v) for v in command], input=input, capture_output=True, timeout=60)
    if (result.returncode == 0) != expect:
        raise AssertionError((command[2:4], result.returncode, result.stderr.decode()[-3000:]))
    return result.stdout


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fixture_source(root, core, rows=40):
    stopped, seeds, local, remote = [root / name for name in ("stopped", "seeds", "local", "remote")]
    data, cfg, release = [stopped / n for n in ("database", "config", "release")]
    for path in (seeds, local, remote, data, cfg, release):
        path.mkdir(mode=0o700, parents=True)
    cfg.chmod(0o750)
    release.chmod(0o755)
    db = data / "nonbiriapi.db"
    rng = random.Random(4807)
    with sqlite3.connect(db) as connection:
        connection.execute("PRAGMA application_id=1312969289")
        connection.execute("PRAGMA user_version=2")
        connection.execute("CREATE TABLE example (value BLOB)")
        connection.executemany("INSERT INTO example VALUES (?)", [(rng.randbytes(1<<17),) for _ in range(rows)])
    connection.close()
    key, env, unit = (cfg / name for name in ("master.key", "admin.env", "nonbiriapi.service"))
    key.write_bytes(b"first synthetic key")
    env.write_bytes(b"first synthetic environment")
    unit.write_bytes(b"synthetic unit\n")
    binary = release / "nonbiriapi"
    binary.write_bytes(b"synthetic binary")
    binary.chmod(0o755)
    (release / "release.env").write_text(f"source_commit={core.SOURCE}\nbinary_sha256={core.digest(binary)}\n")
    (release / "build-info.txt").write_text(f"\tbuild\tvcs.revision={core.SOURCE}\n\tbuild\tvcs.modified=false\n")
    (release / "SHA256SUMS").write_text("".join(f"{core.digest(release/n)}  {n}\n" for n in core.RELEASE_NAMES if n!="SHA256SUMS"))

    return seeds, local, remote, data, cfg, release, db, key, env, unit, rng


def run(root, kit, source_schema, target_schema, kind):
    cli = [sys.executable, "-B", Path(seed.__file__).absolute()]
    core, direct, _ = seed.helpers(kit)
    seeds, local, remote, data, cfg, release, db, key, env, unit, rng = fixture_source(root, core)

    saved = seeds / "baseline"
    old = core.digest(db)
    # Preposition through a real stdin stream, using a separately trusted digest.
    pre = [*cli, "prepare", "--seed-dir", saved, "--database", "-", "--sha256", old]
    check(*pre, input=db.read_bytes()[:-5], expect=False)
    assert not saved.exists()
    check(*pre, input=db.read_bytes())
    check(*pre, input=b"", expect=False)

    def seal(name):
        snap = remote / name
        snap.mkdir()
        context, record = direct.seal_source(core, snap, data, env, key, unit, release, "7"*40,
                                              source_schema, target_schema, kind)
        return snap, context, record

    def commands(snap, record):
        recv = [*cli, "receive", "--seed-dir", saved, "--directory", local / snap.name, "--custody-tools", kit,
                "--context-sha256", record["context_sha256"], "--"]
        send = [*cli, "send", "--directory", snap, "--custody-tools", kit]
        return recv, send

    def verify(snap, context, record, result):
        bundle = local / snap.name
        archive = bundle / "source.tar.gz"
        proof = core.load(bundle / "source.local-custody.json")
        assert core.digest(archive) == result["archive_sha256"] == proof["archive_sha256"]
        assert core.digest(bundle / "transport.json") == proof["seed_transport_sha256"]
        trans = core.load(bundle / "transport.json")
        assert trans["directories"] == {str(p): {"uid": p.stat().st_uid, "gid": p.stat().st_gid,
                "mode": stat.S_IMODE(p.stat().st_mode)} for p in (data, cfg, release)}
        assert trans["seed_sha256"] == old
        for p in bundle.iterdir():
            assert (p.stat().st_uid, p.stat().st_gid, stat.S_IMODE(p.stat().st_mode)) == (0, 0, 0o600)
        with archive.open("rb") as stream:
            core.verify_archive(stream, context)
        direct.accept_uploaded(core, snap, bundle / "source.local-custody.json", result["receipt_sha256"])
        args = [context["source_commit"], context["target_commit"], record["context_sha256"], core.digest(archive)]
        direct.verify_bound(core, snap, *args)
        return args

    # The final main file both grows and changes an old block. All of the last
    # transaction is in the WAL when the final writer exits.
    with sqlite3.connect(db) as connection:
        with connection.blobopen("example", "value", 18) as blob:
            blob.write(b"altered at the existing location")
        connection.execute("INSERT INTO example VALUES (?)", (rng.randbytes(1<<19),))
    connection.close()
    check(sys.executable, "-c", """import os, sqlite3, sys
c = sqlite3.connect(sys.argv[1])
c.execute("PRAGMA journal_mode=WAL")
c.execute("INSERT INTO example VALUES ('final WAL transaction')")
c.commit()
os._exit(0)""", db)
    assert Path(str(db)+"-wal").stat().st_size > 32
    env.write_bytes(b"final synthetic environment")
    key.write_bytes(b"rotated synthetic key")
    os.chown(env, 1111, 2222)
    env.chmod(0o640)
    snap, context, record = seal("grow")
    recv, send = commands(snap, record)

    def rejected(rx, tx):
        check(*rx, *tx, expect=False)
        assert not (local / snap.name).exists()
        assert not (snap / "source.custody-accepted.json").exists()

    other_context = list(recv)
    other_context[-2] = "f"*64
    rejected(other_context, send)
    # Use real sender bytes. Truncation and nonzero SSH-equivalent exits both
    # prevent publishing even if a complete compressed stream has already arrived.
    for fault in ("truncated", "exit", "corrupt", "substitute"):
        proxy = [sys.executable, "-c", """import subprocess, sys
mode = sys.argv[1]
result = subprocess.run(sys.argv[2:], input=sys.stdin.buffer.read(), stdout=subprocess.PIPE, check=True)
data = bytearray(result.stdout)
if mode == "truncated": del data[len(data)//2:]
if mode == "corrupt": data[-8] ^= 1
if mode == "substitute":
    import gzip
    raw = gzip.decompress(data)
    assert raw.count(b"rotated synthetic key") == 1
    data = gzip.compress(raw.replace(b"rotated synthetic key", b"changed synthetic key"))
sys.stdout.buffer.write(data)
sys.exit(31 if mode == "exit" else 0)""", fault, *send]
        rejected(recv, proxy)

    before_fault = (saved / "database").read_bytes()
    for bad in (b"X" + before_fault[1:], before_fault[:-1]):
        (saved / "database").write_bytes(bad)
        rejected(recv, send)
    (saved / "database").write_bytes(before_fault)
    # Interrupt after the real, zero-exit transfer has been fsynced. No sender is
    # available to the verification subprocess. It must rely on this attempt only.
    paused = [sys.executable, "-B", "-c", """import sys
sys.path.insert(0, sys.argv.pop(1))
import seed
def stop(*args): raise SystemExit(29)
seed.finalize = stop
seed.main()""", str(Path(seed.__file__).parent), *recv[3:]]
    check(*paused, *send, expect=False)
    holds = [p.parent for p in local.glob(".seed-attempt-*/grow/transport.json")]
    assert len(holds) == 1 and not (local / "grow").exists()
    # Corrupt the durably received file while the network is unavailable.
    # Keep the failed attempt and retry from the unchanged stopped source.
    damaged = holds[0]
    with (damaged / "source.tar.gz.partial").open("r+b") as file:
        file.truncate(file.seek(0, os.SEEK_END) - 8)
    check(*cli, "verify", "--attempt", damaged, "--custody-tools", kit,
          "--context-sha256", record["context_sha256"], expect=False)
    assert not (local / "grow").exists()
    check(*paused, *send, expect=False)
    holds = [p.parent for p in local.glob(".seed-attempt-*/grow/transport.json") if p.parent != damaged]
    assert len(holds) == 1
    verify_cli = [*cli, "verify", "--attempt", holds[0], "--custody-tools", kit, "--context-sha256"]
    check(*verify_cli, "0"*64, expect=False)
    (holds[0] / "source.tar.gz.partial").rename(holds[0] / "source.tar.gz")
    result = json.loads(check(*verify_cli, record["context_sha256"]))
    t = time.monotonic()
    assert core.digest(db) == context["members"][seed.DB]["sha256"]
    raw_seconds = time.monotonic() - t
    args = verify(snap, context, record, result)
    after = db.read_bytes()
    independently_changed = sum(len(after[p:p+seed.BLOCK]) for p in range(0, len(after), seed.BLOCK)
                                if after[p:p+seed.BLOCK] != before_fault[p:p+seed.BLOCK])
    assert result["changed_database_bytes"] == independently_changed < len(after)
    assert result["delta_wire_bytes"] < result["archive_bytes"]
    assert core.digest(saved / "database") == old
    check(*recv, *send, expect=False)

    # Move only fixture files into an isolated reference directory. Then restore
    # from the canonical final package using the existing extractor and installer.
    (snap / "deployment.phase").write_text("backup_ready\n")
    reference = root / "reference"
    reference.mkdir()
    for p in data.iterdir():
        p.rename(reference / p.name)
    with (local / snap.name / "source.tar.gz").open("rb") as stream:
        direct.extract_restore_stream(core, snap, stream, *args, 1<<30)
    direct.install_restore(core, snap, *args)
    for name, path in direct.paths_for(core, context).items():
        member = context["members"][name]
        assert (core.digest(path), stat.S_IMODE(path.stat().st_mode), path.stat().st_uid, path.stat().st_gid) == (
            member["sha256"], member["mode"], member["uid"], member["gid"])
    assert key.read_bytes() == b"rotated synthetic key"
    with sqlite3.connect(db) as connection:
        assert connection.execute("SELECT COUNT(*) FROM example WHERE value='final WAL transaction'").fetchone() == (1,)
        connection.execute("PRAGMA journal_mode=DELETE")
        connection.execute("DELETE FROM example WHERE rowid > 12")
        connection.commit()
        connection.execute("VACUUM")
    connection.close()

    snap, context, record = seal("shrink")
    recv, send = commands(snap, record)
    assert db.stat().st_size < len(before_fault)
    assert set(context["members"]).isdisjoint({"database/nonbiriapi.db-wal", "database/nonbiriapi.db-shm"})
    shrink = json.loads(check(*recv, *send))
    verify(snap, context, record, shrink)
    # A required member disappears after sealing, then a different configuration
    # is presented under the sealed name. Neither may reuse the earlier emission.
    snap, context, record = seal("incomplete")
    recv, send = commands(snap, record)
    key.rename(root / "held")
    rejected(recv, send)
    key.write_bytes(b"newer than seal")
    rejected(recv, send)
    assert core.digest(saved / "database") == old
    return dict(growth=result, shrink=shrink, existing_custody_accept_and_restore=True,
                stopped_database_read_hash_seconds=raw_seconds, zero_network_verification_resume=True,
                final_wal_transaction=True, seed_preserved=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--custody-tools", required=True, type=Path)
    p.add_argument("--source-schema", required=True, type=Path)
    p.add_argument("--target-schema", required=True, type=Path)
    p.add_argument("--kind", required=True)
    args = p.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="seed-backup-test-") as tmp:
        print(json.dumps(run(Path(tmp), args.custody_tools, json.loads(args.source_schema.read_bytes()),
                             json.loads(args.target_schema.read_bytes()), args.kind), indent=2))
