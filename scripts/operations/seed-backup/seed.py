#!/usr/bin/env python3
"""Preposition an immutable database and reconstruct a sealed direct-source archive on Linux."""
import argparse
import contextlib
import fcntl
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import time


BLOCK = 256 * 1024
DB = "database/nonbiriapi.db"
PROTOCOL = "direct-source-seed-v1"
PAGES = "direct-source-seed-pages-v2"
FULL = "direct-source-full-v1"
MODES = {"coarse": PROTOCOL, "pages": PAGES, "full": FULL}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_exact(stream, size):
    data = stream.read(size)
    require(len(data) == size, "truncated transfer")
    return data


def blocks(stream, size):
    while size:
        block = read_exact(stream, min(BLOCK, size))
        yield block
        size -= len(block)


def json_bytes(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode()


def put_record(stream, value):
    data = json_bytes(value)
    stream.write(struct.pack(">I", len(data)))
    stream.write(data)


def get_record(stream):
    size, = struct.unpack(">I", read_exact(stream, 4))
    require(size <= 1 << 20, "oversized metadata frame")
    return json.loads(read_exact(stream, size))


def flush_file(stream):
    stream.flush()
    os.fsync(stream.fileno())


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def private_dir(path):
    path = Path(path).absolute()
    info = path.lstat()
    require(path.resolve(strict=True) == path and stat.S_ISDIR(info.st_mode)
            and (info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)) == (0, 0, 0o700),
            "expected canonical root:root 0700 directory")
    return path


def fresh_attempt(destination):
    destination = Path(destination).absolute()
    parent = private_dir(destination.parent)
    require(not os.path.lexists(destination), "destination already exists")
    attempt = Path(tempfile.mkdtemp(prefix=".seed-attempt-", dir=parent))
    stage = attempt / destination.name
    print(f"private attempt {stage}", file=sys.stderr)
    stage.mkdir(mode=0o700)
    return stage


def publish(stage, destination):
    sync_dir(stage)
    # Every published directory is nonempty. rename cannot clobber a competing result.
    require(not os.path.lexists(destination), "destination already exists")
    os.rename(stage, destination)
    stage.parent.rmdir()
    sync_dir(destination.parent)


@contextlib.contextmanager
def attempt_lock(stage):
    fd = os.open(stage, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


@contextlib.contextmanager
def baseline(path):
    if path == "-":
        yield sys.stdin.buffer
        return
    path = Path(path).absolute()
    require(path == path.resolve(strict=True), "baseline path contains a link")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as incoming:
        before = os.fstat(fd)
        require(stat.S_ISREG(before.st_mode), "baseline must be a regular file")
        yield incoming
        after = path.lstat()
        require((before.st_dev, before.st_ino, before.st_ctime_ns, before.st_size)
                == (after.st_dev, after.st_ino, after.st_ctime_ns, after.st_size),
                "immutable baseline changed while copying")


def prepare(args):
    stage = fresh_attempt(args.seed_dir)
    full = hashlib.sha256()
    catalog = hashlib.sha256()
    size = 0
    with baseline(args.database) as incoming, (stage / "database").open("xb") as db, (stage / "blocks").open("xb") as index:
        while block := incoming.read(BLOCK):
            require(shutil.disk_usage(stage).free >= args.reserve_bytes + len(block) + 32, "seed disk reserve reached")
            size += len(block)
            full.update(block)
            digest = hashlib.sha256(block).digest()
            catalog.update(digest)
            index.write(digest)
            db.write(block)
        require(full.hexdigest() == args.sha256, "preseed differs from trusted baseline digest")
        flush_file(db)
        flush_file(index)
    manifest = dict(protocol=PROTOCOL, size=size, sha256=full.hexdigest(), catalog_sha256=catalog.hexdigest())
    with (stage / "seed.json").open("xb") as output:
        output.write(json_bytes(manifest))
        flush_file(output)
    publish(stage, args.seed_dir)
    return manifest


def helpers(path):
    # Release-specific schema, member validation, tar layout, compressor identity and
    # custody authority come from the caller's reviewed deployment kit.
    sys.path.insert(0, str(path.resolve(strict=True)))
    import compressed_snapshot
    import direct_source
    import pigz_stream
    return compressed_snapshot, direct_source, pigz_stream


def archive_limit(context):
    size = sum(m["size"] for m in context["members"].values())
    return size + size // 100 + (64 << 20)


def directories(context):
    paths = context["paths"]
    parents = {Path(paths[name]) for name in ("database", "release")}
    parents.update(Path(paths[name]).parent for name in ("environment", "key", "unit"))
    result = {}
    for path in parents:
        info = path.stat()
        result[str(path)] = dict(uid=info.st_uid, gid=info.st_gid, mode=stat.S_IMODE(info.st_mode))
    return result


class FramedArchive:
    """Stream the release kit's canonical gzip bytes once, before its final receipt."""
    def __init__(self, output):
        self.output = output

    def write(self, data):
        for pos in range(0, len(data), 1 << 20):
            piece = memoryview(data)[pos:pos + (1 << 20)]
            self.output.write(struct.pack(">I", len(piece)))
            self.output.write(piece)
        return len(data)

    def flush(self):
        self.output.flush()


def send_full(core, direct, directory, context, seal, request):
    before = directories(context)
    out = sys.stdout.buffer
    put_record(out, dict(request=request, context=context, seal=seal, directories=before))
    started = time.monotonic()
    emitted = direct.emit_source(core, directory, FramedArchive(out), archive_limit(context))
    require(before == directories(context), "stopped directory permissions changed")
    out.write(struct.pack(">I", 0))
    put_record(out, dict(emitted=emitted, sender_archive_seconds=time.monotonic()-started))
    out.flush()


def send(args):
    core, direct, _ = helpers(args.custody_tools)
    directory, context, seal = direct.load_seal(core, args.directory)
    request = get_record(sys.stdin.buffer)
    require(request["protocol"] in MODES.values() and request["context_sha256"] == seal["context_sha256"],
            "request differs from stopped source seal")
    protocol = request["protocol"]
    if protocol == FULL:
        require(not sys.stdin.buffer.read(1), "unexpected full-stream request bytes")
        send_full(core, direct, directory, context, seal, request)
        return
    size = request["size"]
    require(type(size) is int and 0 <= size < 2**50, "invalid seed length")
    index_size = ((size + BLOCK - 1) // BLOCK) * 32
    index_hash = hashlib.sha256()
    with tempfile.TemporaryFile() as index:
        for part in blocks(sys.stdin.buffer, index_size):
            index.write(part)
            index_hash.update(part)
        require((protocol == PAGES or not sys.stdin.buffer.read(1)) and index_hash.hexdigest() == request["catalog_sha256"],
                "truncated or different seed catalog")
        index.seek(0)
        before = directories(context)
        paths = direct.source_unchanged(core, context, seal)
        started = time.monotonic()
        # Issue the *actual* complete sender emission without sending all of it over the wire.
        with open(os.devnull, "wb") as discard:
            emitted = direct.emit_source(core, directory, discard, archive_limit(context))
        emitted_at = time.monotonic()
        hashed = direct.HashWriter(core, sys.stdout.buffer, archive_limit(context) + (16 << 20))
        with gzip.GzipFile(fileobj=hashed, mode="wb", compresslevel=1, mtime=0, filename="") as wire:
            put_record(wire, dict(request=request, context=context, seal=seal, emitted=emitted,
                                  order=list(paths), directories=before))
            changed = coarse_changed = fine_catalog = 0
            for name, path in paths.items():
                with path.open("rb") as source:
                    length = context["members"][name]["size"]
                    if protocol == PAGES and name == DB:
                        import page_delta
                        changed, coarse_changed, fine_catalog = page_delta.send(
                            wire, sys.stdin.buffer, source, index, length, size)
                        require(not source.read(1), "stopped member grew")
                        continue
                    for block in blocks(source, length):
                        if name == DB:
                            if index.read(32) == hashlib.sha256(block).digest():
                                wire.write(b"=")
                                continue
                            wire.write(b"+")
                            changed += len(block)
                        wire.write(block)
                    require(not source.read(1), "stopped member grew")
            direct.source_unchanged(core, context, seal)
            require(before == directories(context), "stopped directory permissions changed")
            put_record(wire, dict(changed_database_bytes=changed, changed_coarse_bytes=coarse_changed if protocol == PAGES else changed,
                                  fine_catalog_bytes=fine_catalog,
                                  sender_archive_seconds=emitted_at-started,
                                  sender_delta_seconds=time.monotonic()-emitted_at))
        hashed.flush()
        if protocol == PAGES:
            require(not sys.stdin.buffer.read(1), "unexpected page signature bytes")


class BlockReader(io.RawIOBase):
    """Expose the reconstructed block iterator to tarfile without a database scratch file."""
    def __init__(self, pieces):
        self.pieces = iter(pieces)
        self.pending = memoryview(b"")

    def readable(self):
        return True

    def readinto(self, target):
        if not self.pending:
            self.pending = memoryview(next(self.pieces, b""))
        length = min(len(target), len(self.pending))
        target[:length] = self.pending[:length]
        self.pending = self.pending[length:]
        return length


def database_blocks(wire, seed, size):
    while size:
        length = min(BLOCK, size)
        tag = read_exact(wire, 1)
        if tag == b"=":
            yield read_exact(seed, length)
        else:
            require(tag == b"+", "unknown database block")
            seed.seek(length, os.SEEK_CUR)
            yield read_exact(wire, length)
        size -= length


def reconstruct(core, direct, pigz, stage, wire, database, header, reserve):
    context = header["context"]
    order = header["order"]
    require(len(order) == len(context["members"]) and set(order) == set(context["members"]),
            "incomplete or duplicate stopped members")
    binary, description = pigz.settings(core)
    require(description == header["emitted"]["compressor"], "reconstruction compressor differs")
    partial = stage / "source.tar.gz.partial"
    with partial.open("xb") as output:
        limit = archive_limit(context)
        writer = direct.HashWriter(core, core.BudgetWriter(output, stage, limit, reserve), limit)
        with pigz.compress(binary, description, writer) as compressed:
            with tarfile.open(fileobj=compressed, mode="w|", format=tarfile.PAX_FORMAT) as archive:
                for name, value in (("manifest.json", core.encoded(context)), ("deployment.phase", b"backup_ready\n")):
                    archive.addfile(core.tar_entry(name, len(value)), io.BytesIO(value))
                for name in order:
                    size = context["members"][name]["size"]
                    source = io.BufferedReader(BlockReader(database(size))) if name == DB else wire
                    archive.addfile(core.tar_entry(name, size), source)
        flush_file(output)
    return writer.count, writer.sha.hexdigest()


def receive(args):
    stage = fresh_attempt(args.directory)
    with attempt_lock(stage):
        return transfer(args, stage)


class AvailableReader:
    # gzip may ask for more input than the small duplex control message. Return
    # bytes already in the pipe so the receiver can acknowledge that message.
    def __init__(self, stream):
        self.read = stream.read1


def save_header(core, direct, stage, header, request):
    require(header["request"] == request, "response differs from requested seed, protocol or seal")
    context = core.validate_context(header["context"])
    require(context["snapshot_id"] == stage.name and hashlib.sha256(core.encoded(context)).hexdigest()
            == request["context_sha256"], "unexpected final snapshot or context digest")
    core.save(stage / "context.json", context)
    core.save(stage / "source.sealed.json", header["seal"])
    _, _, seal = direct.load_seal(core, stage)
    return context, seal


def receive_full(core, direct, stage, incoming, reserve, request):
    header = get_record(incoming)
    context, seal = save_header(core, direct, stage, header, request)
    limit = archive_limit(context)
    with (stage / "source.tar.gz.partial").open("xb") as out:
        archive = direct.HashWriter(core, core.BudgetWriter(out, stage, limit, reserve), limit)
        while True:
            length, = struct.unpack(">I", read_exact(incoming, 4))
            if length == 0:
                break
            require(length <= 1 << 20, "oversized archive frame")
            archive.write(read_exact(incoming, length))
        flush_file(out)
    footer = get_record(incoming)
    core.save(stage / "source.emitted.json", footer["emitted"])
    emitted = direct.load_emission(core, stage, context, seal)
    require(not incoming.read(1), "unexpected bytes after full source archive")
    return header, emitted, archive.count, archive.sha.hexdigest(), {
        "sender_archive_seconds": footer["sender_archive_seconds"]}


def transfer(args, stage):
    core, direct, pigz = helpers(args.custody_tools)
    protocol = MODES[args.transfer]
    started = time.monotonic()
    request = dict(protocol=protocol, context_sha256=args.context_sha256)
    coarse_bytes = 0
    if protocol != FULL:
        require(args.seed_dir is not None, "delta mode requires --seed-dir")
        seed = private_dir(args.seed_dir)
        for name in ("database", "blocks", "seed.json"):
            core.private_file(seed / name)
        manifest = core.load(seed / "seed.json")
        require(args.seed_sha256 is None or manifest["sha256"] == args.seed_sha256, "selected baseline differs from trusted digest")
        require(manifest["protocol"] == PROTOCOL and core.digest(seed / "database") == manifest["sha256"]
                and (seed / "database").stat().st_size == manifest["size"], "stored seed identity differs")
        request = dict(manifest, **request)
        coarse_bytes = (seed / "blocks").stat().st_size
        require(coarse_bytes == ((manifest["size"] + BLOCK - 1) // BLOCK) * 32, "incorrect coarse catalog length")
    seed_checked = time.monotonic()
    command = args.sender[1:] if args.sender[:1] == ["--"] else args.sender
    require(command, "supply the local or SSH sender command after --")
    proc = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    reply = {"fine_catalog_bytes": 0}
    try:
        put_record(proc.stdin, request)
        if protocol != FULL:
            with (seed / "blocks").open("rb") as index:
                shutil.copyfileobj(index, proc.stdin, BLOCK)
        if protocol == PAGES:
            proc.stdin.flush()
        else:
            proc.stdin.close()
        raw = AvailableReader(proc.stdout) if protocol == PAGES else proc.stdout
        wire_hash = direct.HashReader(core, raw, 2**51)
        if protocol == FULL:
            header, emitted, count, digest, metrics = receive_full(
                core, direct, stage, wire_hash, args.reserve_bytes, request)
        else:
            with gzip.GzipFile(fileobj=wire_hash, mode="rb") as wire:
                header = get_record(wire)
                context, seal = save_header(core, direct, stage, header, request)
                core.save(stage / "source.emitted.json", header["emitted"])
                emitted = direct.load_emission(core, stage, context, seal)
                with (seed / "database").open("rb") as saved:
                    def database(size):
                        if protocol == PAGES:
                            import page_delta
                            return page_delta.receive(wire, proc.stdin, saved, size, manifest["size"], reply)
                        return database_blocks(wire, saved, size)
                    count, digest = reconstruct(core, direct, pigz, stage, wire, database, header, args.reserve_bytes)
                metrics = get_record(wire)
                if protocol == PAGES:
                    proc.stdin.close()
                    require(metrics["fine_catalog_bytes"] == reply["fine_catalog_bytes"], "page catalog length differs")
                require(wire.read(1) == b"", "unexpected trailing delta")
        rc = proc.wait()
        require(rc == 0, "sender or SSH failed")
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait()
        proc.stdin.close()
        proc.stdout.close()
    reconstructed = time.monotonic()
    require(count == emitted["archive_bytes"] and digest == emitted["archive_sha256"],
            "rebuilt archive differs from independent stopped sender")
    upload = len(json_bytes(request)) + 4 + coarse_bytes + reply["fine_catalog_bytes"]
    core.save(stage / "transport.json", dict(transport_exit=rc, archive_bytes=count, archive_sha256=digest,
              kind=protocol, delta_wire_bytes=wire_hash.count, delta_wire_sha256=wire_hash.sha.hexdigest(),
              catalog_bytes=coarse_bytes, fine_catalog_bytes=reply["fine_catalog_bytes"],
              uploaded_bytes=upload, seed_sha256=request.get("sha256"), context_sha256=args.context_sha256,
              directories=header["directories"], timings=dict(metrics, seed_verify_seconds=seed_checked-started,
                    rebuild_including_sender_seconds=reconstructed-seed_checked)))
    return finalize(core, direct, stage, args.directory, args.context_sha256)


def finalize(core, direct, stage, destination, expected_context):
    _, context, seal = direct.load_seal(core, stage)
    emitted = direct.load_emission(core, stage, context, seal)
    core.private_file(stage / "transport.json")
    transport = core.load(stage / "transport.json")
    require(transport["kind"] in MODES.values() and transport["transport_exit"] == 0
            and transport["context_sha256"] == expected_context == seal["context_sha256"]
            and all(transport[k] == emitted[k] for k in ("archive_bytes", "archive_sha256")),
            "complete transfer for the trusted stopped seal required")
    count, digest = emitted["archive_bytes"], emitted["archive_sha256"]
    partial, final = stage / "source.tar.gz.partial", stage / "source.tar.gz"
    require(os.path.lexists(partial) != os.path.lexists(final), "ambiguous local archive")
    archive = partial if partial.exists() else final
    started = time.monotonic()
    before = core.private_file(archive)
    with archive.open("rb") as incoming:
        read = direct.HashReader(core, incoming, count)
        core.verify_archive(read, context)
    require(read.count == count and read.sha.hexdigest() == digest, "archive verifier digest differs")
    audited = time.monotonic()
    disk_sha = core.digest(archive)
    require(core.private_file(archive) == before and disk_sha == digest, "on-disk archive changed")
    disk_checked = time.monotonic()
    proof = dict(archive_bytes=read.count, archive_sha256=read.sha.hexdigest(),
                 binding=dict(context_sha256=expected_context))
    path = stage / "source.local-custody.json"
    if path.exists():
        receipt = direct.custody_binding(core, stage, context, seal, emitted, path, core.digest(path))
        require(archive == final and before == receipt["local_archive_identity"], "local archive identity changed")
    else:
        receipt = direct.verify_local_source(core, stage, transport["transport_exit"], proof, disk_sha)
    # Bind directory permissions and real wire bytes before the first publication.
    transport_sha = core.digest(stage / "transport.json")
    if "seed_transport_sha256" in receipt:
        require(receipt["seed_transport_sha256"] == transport_sha, "directory or transfer record changed")
    else:
        receipt["seed_transport_sha256"] = transport_sha
        core.save(path, receipt, replace=True)
    result = dict(transport["timings"], receipt_sha256=core.digest(path), archive_sha256=digest,
                  archive_bytes=count, delta_wire_bytes=transport["delta_wire_bytes"],
                  transfer=transport["kind"], uploaded_bytes=transport.get("uploaded_bytes"),
                  database_bytes=context["members"][DB]["size"], member_verify_seconds=audited-started,
                  disk_reread_seconds=disk_checked-audited)
    core.save(stage / "seed-result.json", result, replace=True)
    publish(stage, destination)
    return result


def verify(args):
    core, direct, _ = helpers(args.custody_tools)
    stage = private_dir(args.attempt)
    attempt = private_dir(stage.parent)
    destination = private_dir(attempt.parent) / stage.name
    require(attempt.name.startswith(".seed-attempt-") and not os.path.lexists(destination),
            "expected unpublished receive attempt")
    with attempt_lock(stage):
        return finalize(core, direct, stage, destination, args.context_sha256)


def main():
    os.umask(0o077)
    require(sys.platform == "linux" and os.geteuid() == 0, "Linux root is required by the custody format")
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest="action", required=True)
    prep = subs.add_parser("prepare", help="copy and index a trusted immutable database")
    prep.add_argument("--database", required=True, help="immutable file or '-' for binary stdin")
    prep.add_argument("--sha256", required=True, help="independently trusted baseline SHA-256")
    recv = subs.add_parser("receive", help="run a sender and verify a new local recovery package")
    sender = subs.add_parser("send", help="emit the delta for an existing stopped source seal")
    resume = subs.add_parser("verify", help="resume completed transport verification without retransmission")
    resume.add_argument("--attempt", type=Path, required=True)
    for p in (sender, recv, resume):
        p.add_argument("--custody-tools", type=Path, required=True)
    for p in (sender, recv):
        p.add_argument("--directory", type=Path, required=True)
    for p in (prep, recv):
        p.add_argument("--seed-dir", type=Path, required=p is prep)
        p.add_argument("--reserve-bytes", type=int, default=1 << 30)
    for p in (recv, resume):
        p.add_argument("--context-sha256", required=True, help="digest of this operation's trusted stopped context")
    recv.add_argument("--seed-sha256", help="trusted identity of the selected prepared baseline")
    recv.add_argument("--transfer", choices=MODES, default="coarse", help="explicit wire protocol; coarse is compatible with v1")
    recv.add_argument("sender", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    require(getattr(args, "reserve_bytes", 0) >= 0, "negative disk reserve")
    if args.action == "send":
        send(args)
    else:
        result = {"prepare": prepare, "receive": receive, "verify": verify}[args.action](args)
        print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except (OSError, EOFError, ValueError, KeyError, tarfile.TarError) as error:
        sys.exit(f"Seed backup stopped: {error}")
