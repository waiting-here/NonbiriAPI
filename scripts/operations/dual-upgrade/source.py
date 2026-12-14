"""Verify a direct-source custody set while materializing two private work copies."""
import contextlib
import gzip
import hashlib
import json
import os
import re
import subprocess
import tarfile
import uuid

from common import BLOCK, DB, canonical, digest, identity, load, private_dir, publish, require, small, sync_dir

REC = "source.local-custody.json"
BASE = {"database/" + DB, "config/master.key", "config/admin.env", "config/nonbiriapi.service",
        *("previous-release/" + n for n in ("nonbiriapi", "release.env", "SHA256SUMS", "build-info.txt"))}
SIDES = {"database/" + DB + s for s in ("-wal", "-shm", "-journal")}


def custody(folder, expected):
    receipt_path = folder / REC
    require(digest(receipt_path) == expected, "custody receipt differs from trusted acknowledgement")
    c, sealed, emitted, receipt = [load(folder / n) for n in
                                    ("context.json", "source.sealed.json", "source.emitted.json", REC)]
    bindings = {k: c[k] for k in ("snapshot_id", "source_commit", "target_commit")}
    require(c["version"] == 1 and re.fullmatch(r"v\d+-release-compressed-source", c["kind"])
            and bindings["snapshot_id"] == folder.name, "unknown archive format or snapshot identity")
    for record, kind in [(sealed, "seal"), (emitted, "emission"), (receipt, "local-custody")]:
        require(record["kind"] == "release-direct-source-" + kind + "-v1"
                and all(record[k] == v for k, v in bindings.items())
                and record["context_sha256"] == digest(folder / "context.json"), "custody records differ")
    require(receipt["verified"] is True and receipt["members_verified"] is True
            and receipt["transport_exit"] == emitted["compressor_exit"] == 0
            and receipt["seal_sha256"] == emitted["seal_sha256"] == digest(folder / "source.sealed.json")
            and receipt["emission_sha256"] == digest(folder / "source.emitted.json")
            and receipt["disk_reread_sha256"] == receipt["archive_sha256"] == emitted["archive_sha256"]
            and receipt["archive_bytes"] == emitted["archive_bytes"]
            and set(sealed["source_members"]) == set(c["members"]), "incomplete or mismatched custody")
    require(BASE <= set(c["members"]) <= BASE | SIDES, "unexpected or missing backup members")
    for name, m in c["members"].items():
        require(isinstance(m["size"], int) and m["size"] >= 0 and re.fullmatch("[0-9a-f]{64}", m["sha256"])
                and all(type(m[k]) is int and m[k] >= 0 for k in ("uid", "gid", "mode"))
                and m["mode"] <= 0o7777, "invalid member metadata: " + name)
        s = sealed["source_members"][name]
        require(all(s[k] == m[k] for k in ("size", "uid", "gid"))
                and s["mode"] & 0o7777 == m["mode"], "sealed member metadata differs: " + name)
    return c, receipt


class Wire:
    def __init__(self, stream):
        self.stream = stream
        self.hash = hashlib.sha256()

    def read(self, size):
        block = self.stream.read(size)
        self.hash.update(block)
        return block


def extract(job, folder, c, receipt):
    archive = folder / "source.tar.gz"
    before = identity(archive, private=False)
    require(before[2] == receipt["archive_bytes"], "archive length differs")
    selected = {n for n in c["members"] if not n.startswith("previous-release/")}
    for role in ("audit", "convert"):
        sub = job / role
        sub.mkdir()
        for name in ("database", "config"):
            (sub / name).mkdir()
    manifest = small(folder / "context.json")
    special = {"manifest.json": manifest, "deployment.phase": b"backup_ready\n"}
    seen = set()
    with archive.open("rb", buffering=8 * BLOCK) as raw:
        wire = Wire(raw)
        with gzip.GzipFile(fileobj=wire) as gz, tarfile.open(fileobj=gz, mode="r|") as tar:
            for entry in tar:
                name = entry.name
                require(name not in seen and name in (c["members"].keys() | special.keys())
                        and entry.isfile() and not entry.sparse and entry.mode == 0o600
                        and entry.uid == entry.gid == 0, "invalid or duplicate tar member")
                seen.add(name)
                stream = tar.extractfile(entry)
                if name in special:
                    require(entry.size == len(special[name]) and stream.read() == special[name], "archive metadata differs")
                    continue
                member = c["members"][name]
                require(entry.size == member["size"], "member length differs")
                with contextlib.ExitStack() as stack:
                    outputs = [stack.enter_context((job / role / name).open("xb")) for role in ("audit", "convert")
                               if name in selected]
                    h = hashlib.sha256()
                    for block in iter(lambda: stream.read(BLOCK), b""):
                        h.update(block)
                        for out in outputs:
                            out.write(block)
                    require(h.hexdigest() == member["sha256"], "archive member hash differs: " + name)
                    for out in outputs:
                        out.flush()
                        os.fsync(out.fileno())
            # Drain the gzip trailer as well. The pinned wire SHA covers tar padding.
            while gz.read(BLOCK):
                pass
        require(seen == c["members"].keys() | special.keys() and wire.hash.hexdigest() == receipt["archive_sha256"]
                and identity(archive, private=False) == before, "full source archive verification failed")
    for role in ("audit", "convert"):
        for name in ("config", "database", ""):
            sync_dir(job / role / name)
    return before


def pair_record(pair, context, receipt):
    """Bind the copies produced by a trusted receiver after verifying the archive.

    The receiver has already checked the stream and every member hash as it
    wrote both copies. File identities let prepare notice an intervening edit
    without reading two databases or decompressing the recovery set again.
    """
    pair = private_dir(pair)
    members = context["members"]
    require(BASE <= set(members) <= BASE | SIDES, "unexpected or missing backup members")
    selected = {n for n in members if not n.startswith("previous-release/")}
    copies = {}
    for role in ("audit", "convert"):
        root = private_dir(pair / role)
        require({p.name for p in root.iterdir()} == {"config", "database"}, "unexpected work directory")
        files = {p.relative_to(root).as_posix() for sub in ("config", "database")
                 for p in private_dir(root / sub).iterdir()}
        require(files == selected, "unexpected or missing work file")
        copies[role] = {n: identity(root / n) for n in selected}
        require(all(v[2] == members[n]["size"] for n, v in copies[role].items()), "work file length differs")
    require(all(copies["audit"][n][:2] != v[:2] for n, v in copies["convert"].items()), "working files alias")
    return dict(kind="verified-direct-source-pair-v1", snapshot=context["snapshot_id"],
                context_sha256=receipt["context_sha256"], archive_sha256=receipt["archive_sha256"],
                archive_bytes=receipt["archive_bytes"], members=members, copies=copies)


def adopt_pair(job, folder, c, receipt, pair, expected):
    pair = private_dir(pair)
    require(pair.parent == job.parent and pair != job, "stage both copies next to the new job")
    require(pair != folder and pair not in folder.parents and folder not in pair.parents,
            "work and custody must be separate")
    require(not os.path.lexists(job), "expected a new job directory")
    require({p.name for p in pair.iterdir()} == {"pair.json", "audit", "convert"}, "unexpected staging contents")
    proof = pair / "pair.json"
    identity(proof)
    raw = small(proof)
    require(hashlib.sha256(raw).hexdigest() == expected, "receiver's pair record differs")
    verified = json.loads(raw)
    require(verified == pair_record(pair, c, receipt), "work copies differ from verified receipt")
    archive = identity(folder / "source.tar.gz", private=False)
    require(archive[2] == receipt["archive_bytes"], "archive length differs")
    pair.rename(job)
    sync_dir(job.parent)
    return archive, verified["copies"]


def prepare(args):
    folder = canonical(args.custody)
    job = canonical(args.job)
    require(folder != job and folder not in job.parents and job not in folder.parents, "work and custody must be separate")
    private_dir(job.parent)
    c, receipt = custody(folder, args.custody_sha)
    require(c["target_commit"] == args.target_commit and re.fullmatch("[0-9a-f]{40}", args.target_commit), "custody target differs from reviewed release")
    converter, server = canonical(args.converter), canonical(args.server)
    for path, expected in ((converter, args.converter_sha), (server, args.server_sha)):
        require(digest(path) == expected, "release executable differs from trusted checksum")
    target = c["target_schema"]
    def descriptor(argv):
        return json.loads(subprocess.check_output(argv, timeout=20))
    migration = descriptor([converter, "--schema-info", "--json"])
    runtime = descriptor([server, "maintenance", "schema-info", "--json"])
    require(all(runtime[k] == migration[k] == target[k] for k in
                ("schema_version", "schema_hash", "manifest_hash", "database_release", "application_id", "user_version")),
            "server and converter must match the custody target")
    src = c["source_schema"]
    require(any(s["source_commit"] == c["source_commit"] and s["source_schema_version"] == src["schema_version"]
                and s["source_manifest_hash"] == src["manifest_hash"] and s["target_schema_version"] == target["schema_version"]
                and s["tool"] == runtime["upgrade_tool"] for s in migration["offline_conversions"]),
            "converter does not accept the sealed release")
    pair, expected = getattr(args, "verified_pair", None), getattr(args, "pair_sha", None)
    require((pair is None) == (expected is None), "supply --verified-pair and --pair-sha together")
    if pair is None:
        job.mkdir(mode=0o700)
        source_state = extract(job, folder, c, receipt)
        copies = pair_record(job, c, receipt)["copies"]
    else:
        source_state, copies = adopt_pair(job, folder, c, receipt, pair, expected)
        require(copies == pair_record(job, c, receipt)["copies"], "working files changed during handoff")
    publish(job / REC, small(folder / REC))
    binding = dict(job=uuid.uuid4().hex, snapshot=c["snapshot_id"], source=c["source_commit"], target=c["target_commit"],
                   context_sha256=receipt["context_sha256"], custody_sha256=args.custody_sha,
                   archive_sha256=receipt["archive_sha256"], converter_sha256=args.converter_sha,
                   server_sha256=args.server_sha, source_version=src["schema_version"], target_version=target["schema_version"],
                   target_manifest=target["manifest_hash"], target_release=target["database_release"], tool=runtime["upgrade_tool"])
    publish(job / "job.json", dict(binding=binding, copies=copies, members=c["members"], custody=str(folder),
                                  archive_state=source_state, converter=str(converter), server=str(server)))
    sync_dir(job.parent)
