"""Verify a direct-source custody set while materializing two private work copies."""
import contextlib
import gzip
import hashlib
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
    with archive.open("rb") as raw:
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
        import json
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
    job.mkdir(mode=0o700)
    source_state = extract(job, folder, c, receipt)
    publish(job / REC, small(folder / REC))
    binding = dict(job=uuid.uuid4().hex, snapshot=c["snapshot_id"], source=c["source_commit"], target=c["target_commit"],
                   context_sha256=receipt["context_sha256"], custody_sha256=args.custody_sha,
                   archive_sha256=receipt["archive_sha256"], converter_sha256=args.converter_sha,
                   server_sha256=args.server_sha, source_version=src["schema_version"], target_version=target["schema_version"],
                   target_manifest=target["manifest_hash"], target_release=target["database_release"], tool=runtime["upgrade_tool"])
    copies = {r: {n: identity(job / r / n) for n in c["members"] if not n.startswith("previous-release/")}
              for r in ("audit", "convert")}
    require(all(copies["audit"][n][:2] != v[:2] for n, v in copies["convert"].items()), "working files alias")
    publish(job / "job.json", dict(binding=binding, copies=copies, members=c["members"], custody=str(folder),
                                  archive_state=source_state, converter=str(converter), server=str(server)))
    sync_dir(job.parent)
