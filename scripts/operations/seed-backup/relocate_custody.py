#!/usr/bin/env python3
"""Transfer a release kit's verified Linux archive to native Windows custody."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import time

BASE = ("context.json", "source.sealed.json", "source.emitted.json")
CUSTODY = "source.local-custody.json"
TRANSPORT = "transport.json"
ORIGIN = "source.linux-custody.json"
ORIGIN_TRANSPORT = "source.linux-transport.json"
ARCHIVE = "source.tar.gz"
CHUNK = 1024 * 1024


def require(ok, message):
    if not ok:
        raise ValueError(message)


def tools(path):
    sys.path.insert(0, str(path.resolve(strict=True)))
    import compressed_snapshot as core
    import direct_source as direct
    return core, direct


def checked_binding(core, direct, folder, receipt, receipt_sha, transport, transport_sha=None):
    _, ctx, seal = direct.load_seal(core, folder)
    core.release.check_context(ctx)
    emitted = direct.load_emission(core, folder, ctx, seal)
    local = direct.custody_binding(core, folder, ctx, seal, emitted, folder / receipt, receipt_sha)
    actual = core.digest(folder / transport)
    # Some original release receivers have no transport hash in their custody
    # receipt. In that case an independently trusted transport pin is required.
    bound = local.get("seed_transport_sha256")
    require((bound or transport_sha) and (bound is None or actual == bound)
            and (transport_sha is None or actual == transport_sha), "trusted transport hash differs or is absent")
    tr = core.load(folder / transport)
    require(tr["transport_exit"] == 0 and all(tr[k] == emitted[k] for k in ("archive_sha256", "archive_bytes")),
            "transport does not describe the verified emission")
    return ctx, emitted, local, tr


def copy_exact(source, dest, count, expected):
    remaining, h = count, hashlib.sha256()
    while remaining:
        block = source.read(min(remaining, CHUNK))
        require(block, "archive stream interrupted")
        h.update(block)
        require(dest is None or dest.write(block) == len(block), "short archive write")
        remaining -= len(block)
    require(not source.read(1) and h.hexdigest() == expected, "archive digest or stream extent differs")


def read_exact(source, n):
    data = bytearray()
    while len(data) < n:
        part = source.read(n - len(data))
        require(part, "metadata stream interrupted")
        data.extend(part)
    return bytes(data)


def export_linux(a, core, direct):
    require(sys.platform == "linux", "Linux custody must be opened on Linux")
    require(not sys.stdout.isatty(), "archive export requires a binary pipe")
    folder = core.private_directory(a.directory)
    _, emitted, receipt, _ = checked_binding(core, direct, folder, CUSTODY, a.receipt_sha256,
                                            TRANSPORT, a.linux_transport_sha256)
    archive = folder / ARCHIVE
    identity = core.private_file(archive)
    require(identity == receipt["local_archive_identity"] and identity["size"] == emitted["archive_bytes"],
            "source archive no longer has the verified Linux identity")
    wire = sys.stdout.buffer
    for name in (*BASE, CUSTODY, TRANSPORT):
        core.private_file(folder / name)
        with (folder / name).open("rb") as record:
            raw = record.read(core.SMALL_LIMIT + 1)
        core.parse(raw)
        wire.write(struct.pack("!I", len(raw)))
        wire.write(raw)
    with archive.open("rb") as source:
        copy_exact(source, wire, emitted["archive_bytes"], emitted["archive_sha256"])
    require(identity == core.private_file(archive), "source archive changed during export")
    wire.flush()


def abs_clean(path):
    p = Path(path)
    require(p.is_absolute() and p == p.resolve(strict=True), "noncanonical path")
    for item in (p, *p.parents):
        require(not item.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT, "reparse point in path")
    return p


def file_id(path):
    s = path.lstat()
    require(s.st_ino != 0 and s.st_dev != 0, "volume or file ID unavailable")
    return [s.st_dev, s.st_ino]


def acl(policy, paths):
    # Use native Windows PowerShell for the established .NET Framework ACL
    # checker. Paths are process data, never interpolated into PS source code.
    env = os.environ.copy()
    env.update(CUSTODY_ACL_PATHS=json.dumps([str(p) for p in paths]), CUSTODY_ACL_SCRIPT=str(policy["script"]))
    cmd = ("$ErrorActionPreference='Stop'; "
           "foreach($p in (ConvertFrom-Json $env:CUSTODY_ACL_PATHS)){ & $env:CUSTODY_ACL_SCRIPT -Directory $p }")
    subprocess.run([str(Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"),
                    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", cmd],
                   stdout=subprocess.DEVNULL, check=True, env=env)


def policy_for(a, core):
    require(os.name == "nt", "custody must be opened with native Windows Python")
    require(core.digest(a.policy) == a.policy_sha256, "wrong custody policy pin")
    policy = core.load(a.policy)
    root, parent = abs_clean(policy["inventory"]), abs_clean(policy["destination_parent"])
    require(parent.is_relative_to(root) and parent.is_dir() and root.is_dir(), "destination outside custody inventory")
    script = abs_clean(policy["acl_script"])
    require(core.digest(script) == policy["acl_sha256"], "wrong DACL checker pin")
    policy.update(root=root, parent=parent, script=script)
    name = a.snapshot
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", name) and not name.endswith(".")
            and not re.fullmatch(r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", name, re.I), "unsafe snapshot name")
    acl(policy, [parent])
    return policy, parent / name


def win_location(policy, folder, final):
    return dict(inventory_id=file_id(policy["root"]), parent_id=file_id(policy["parent"]),
                directory_id=file_id(folder), path=str(final / ARCHIVE))


def load_origin(a, core, direct, folder):
    ctx, emitted, old, tr = checked_binding(core, direct, folder, ORIGIN, a.receipt_sha256,
                                             ORIGIN_TRANSPORT, a.linux_transport_sha256)
    require(ctx["snapshot_id"] == a.snapshot and emitted["context_sha256"] == a.context_sha256
            and emitted["archive_sha256"] == a.archive_sha256, "expected snapshot, context or archive differs")
    return emitted, old, tr


def run_receiver(a, core, direct):
    policy, final = policy_for(a, core)
    require(not os.path.lexists(final), "custody destination already exists")
    require(a.command and a.command[0] == "--" and len(a.command) > 1, "exporter command required")
    require(a.reserve_bytes >= 0, "negative disk reserve")
    started = time.monotonic()
    # The release kit needs a folder named after the seal. The nested staging
    # directory and final parent share one volume. Native rename refuses overwrite.
    with tempfile.TemporaryDirectory(prefix=".relocate-", dir=policy["parent"]) as staging:
        folder = Path(staging) / final.name
        folder.mkdir()
        acl(policy, [folder])
        with subprocess.Popen(a.command[1:], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as proc:
            try:
                for name in (*BASE, ORIGIN, ORIGIN_TRANSPORT):
                    n = struct.unpack("!I", read_exact(proc.stdout, 4))[0]
                    require(0 < n <= core.SMALL_LIMIT, "invalid metadata length")
                    raw = read_exact(proc.stdout, n)
                    core.parse(raw)
                    with (folder / name).open("xb") as meta:
                        meta.write(raw)
                        meta.flush()
                        os.fsync(meta.fileno())
                emitted, old, tr = load_origin(a, core, direct, folder)
                count = emitted["archive_bytes"]
                core.room(folder, count + a.reserve_bytes)
                partial = folder / (ARCHIVE + ".partial")
                with partial.open("xb") as dest:
                    acl(policy, [partial])
                    copy_exact(proc.stdout, dest, count, a.archive_sha256)
                    dest.flush()
                    os.fsync(dest.fileno())
                require(proc.wait() == 0, "exporter did not exit successfully")
            finally:
                proc.stdout.close()
                if proc.poll() is None:
                    proc.kill()
        transferred = time.monotonic()
        identity = core.private_file(partial)
        disk_sha = core.digest(partial)
        require(identity == core.private_file(partial) and disk_sha == a.archive_sha256, "destination disk reread differs")
        reread = time.monotonic()
        relocation = dict(kind="verified-linux-to-windows-v1", linux_receipt_sha256=a.receipt_sha256,
                          linux_transport_sha256=core.digest(folder / ORIGIN_TRANSPORT),
                          policy_sha256=a.policy_sha256, storage=win_location(policy, folder, final))
        transport = dict(relocation=relocation, transport_exit=0, archive_bytes=count, archive_sha256=disk_sha)
        if "directories" in tr:
            transport["directories"] = tr["directories"]
        core.save(folder / TRANSPORT, transport)
        proof = dict(archive_bytes=old["archive_bytes"], archive_sha256=old["archive_sha256"],
                     binding=dict(context_sha256=old["context_sha256"]))
        new = direct.verify_local_source(core, folder, 0, proof=proof, disk_sha=disk_sha)
        new.update(relocation=relocation, seed_transport_sha256=core.digest(folder / TRANSPORT))
        core.save(folder / CUSTODY, new, replace=True)
        pin = core.digest(folder / CUSTODY)
        require(pin != a.receipt_sha256, "receipt was not reissued")
        audit(a, core, direct, policy, folder, final, pin)
        # Request write-through publication of this completed directory on NTFS.
        import ctypes
        from ctypes import wintypes
        move = ctypes.WinDLL("kernel32", use_last_error=True).MoveFileExW
        move.argtypes = (wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD)
        move.restype = wintypes.BOOL
        if not move(str(folder), str(final), 0x8):  # MOVEFILE_WRITE_THROUGH, no replacement
            raise ctypes.WinError(ctypes.get_last_error())
        require(win_location(policy, final, final) == relocation["storage"] and
                core.private_file(final / ARCHIVE) == new["local_archive_identity"], "published identity differs")
    print(json.dumps(dict(windows_receipt_sha256=pin, archive_sha256=disk_sha, archive_bytes=count,
                          receive_fsync_seconds=transferred-started, disk_reread_seconds=reread-transferred,
                          total_seconds=time.monotonic()-started)))


def audit(a, core, direct, policy, folder, final, win_pin):
    abs_clean(folder)
    paths = [folder / n for n in (*BASE, ORIGIN, ORIGIN_TRANSPORT, TRANSPORT, CUSTODY, ARCHIVE)]
    acl(policy, paths)
    for path in paths:
        core.private_file(path)
    emitting, _, linux_transport = load_origin(a, core, direct, folder)
    _, emitted, receipt, tr = checked_binding(core, direct, folder, CUSTODY, win_pin, TRANSPORT)
    expected = dict(kind="verified-linux-to-windows-v1", linux_receipt_sha256=a.receipt_sha256,
                    linux_transport_sha256=core.digest(folder / ORIGIN_TRANSPORT),
                    policy_sha256=a.policy_sha256, storage=win_location(policy, folder, final))
    require(emitting == emitted and receipt["relocation"] == tr["relocation"] == expected and
            tr.get("directories") == linux_transport.get("directories") and
            receipt["local_archive_identity"] == core.private_file(folder / ARCHIVE),
            "Windows receipt, transport or storage identity differs")
    return receipt


def emit_windows(a, core, direct):
    require(a.part == "verify" or not sys.stdout.isatty(), "custody relay requires a binary pipe")
    policy, final = policy_for(a, core)
    receipt = audit(a, core, direct, policy, final, final, a.windows_receipt_sha256)
    archive = final / ARCHIVE
    if a.part in ("archive", "recovery"):
        if a.part == "recovery":
            raw = (final / TRANSPORT).read_bytes()
            require(hashlib.sha256(raw).hexdigest() == receipt["seed_transport_sha256"], "transport record changed")
            sys.stdout.buffer.write(struct.pack("!I", len(raw)) + raw)
        with archive.open("rb") as source:
            copy_exact(source, sys.stdout.buffer, receipt["archive_bytes"], a.archive_sha256)
        require(core.private_file(archive) == receipt["local_archive_identity"], "archive changed while relaying")
    elif a.part == "receipt":
        raw = (final / CUSTODY).read_bytes()
        require(hashlib.sha256(raw).hexdigest() == a.windows_receipt_sha256, "receipt changed while relaying")
        sys.stdout.buffer.write(raw)
    else:
        require(core.digest(archive) == a.archive_sha256, "Windows disk reread differs")
        print(json.dumps({"verified": True, "archive_bytes": receipt["archive_bytes"]}))
    sys.stdout.buffer.flush()


def stage_receipt_linux(a, core, direct):
    """Prepare a bounded receipt upload. Only the release controller may ACK."""
    require(sys.platform == "linux" and os.geteuid() == 0, "native Linux root required")
    os.umask(0o077)
    job, ctx, seal = direct.load_seal(core, a.directory)
    core.release.check_context(ctx)
    emitted = direct.load_emission(core, job, ctx, seal)
    require(seal["context_sha256"] == a.context_sha256 and emitted["archive_sha256"] == a.archive_sha256,
            "different stopped job")
    require(not os.path.lexists(job / "source.custody-accepted.json"), "job already acknowledged")
    existing = job / "received-source.local-custody.json"
    require(not os.path.lexists(existing) or core.digest(existing) == a.windows_receipt_sha256,
            "a different receipt is already staged by the controller")
    raw = sys.stdin.buffer.read(core.SMALL_LIMIT + 1)
    require(hashlib.sha256(raw).hexdigest() == a.windows_receipt_sha256, "uploaded Windows receipt hash differs")
    value = core.parse(raw)
    require(value.get("relocation", {}).get("kind") == "verified-linux-to-windows-v1" and
            value["relocation"]["policy_sha256"] == a.policy_sha256, "wrong custody receiver policy")
    name = "pending-windows-" + a.windows_receipt_sha256 + ".json"
    with tempfile.TemporaryDirectory(prefix=".receipt-", dir=job) as stage:
        tmp = Path(stage) / name
        core.save(tmp, value)
        direct.custody_binding(core, job, ctx, seal, emitted, tmp, a.windows_receipt_sha256)
        final = job / name
        try:
            os.link(tmp, final)
        except FileExistsError:
            pass
        else:
            tmp.unlink()
        core.private_file(final)
        require(core.digest(final) == a.windows_receipt_sha256, "existing receipt upload differs")
        core.sync_dir(job)
    print(json.dumps(dict(receipt_name=name, staged=True)))


def restore_linux(a, core, direct):
    """Requires the original controller's trusted ACK. Changes only a new local restore directory."""
    require(sys.platform == "linux" and os.geteuid() == 0, "native Linux root required")
    os.umask(0o077)
    from compare_transfer import restore_stream
    job, ctx, seal = direct.load_seal(core, a.directory)
    core.release.check_context(ctx)
    _, emitted = direct.verify_bound(core, job, ctx["source_commit"], ctx["target_commit"], a.context_sha256, a.archive_sha256)
    ack = core.load(job / "source.custody-accepted.json")
    require(ack["custody_sha256"] == a.windows_receipt_sha256, "job did not acknowledge this Windows receipt")
    receipt = core.load(job / "received-source.local-custody.json")
    relocation = receipt["relocation"]
    require(relocation["kind"] == "verified-linux-to-windows-v1" and relocation["policy_sha256"] == a.policy_sha256,
            "accepted custody policy differs")
    dest = a.restore_dir.absolute()
    core.private_directory(dest.parent)
    require(not os.path.lexists(dest) and dest == dest.resolve() and not any(dest.is_relative_to(Path(p))
            for p in (job, ctx["paths"]["database"], ctx["paths"]["release"],
                      *(str(Path(ctx["paths"][k]).parent) for k in ("environment", "key", "unit")))),
            "restore root exists or overlaps original source")
    require(a.reserve_bytes >= 0, "negative disk reserve")
    total = sum(m["size"] for m in ctx["members"].values())
    core.room(dest.parent, total + a.reserve_bytes)
    stream = sys.stdin.buffer
    length = struct.unpack("!I", read_exact(stream, 4))[0]
    require(0 < length <= core.SMALL_LIMIT, "invalid restore metadata length")
    raw = read_exact(stream, length)
    require(hashlib.sha256(raw).hexdigest() == receipt["seed_transport_sha256"], "wrong Windows transport")
    tr = core.parse(raw)
    require(tr["relocation"] == relocation and tr["transport_exit"] == 0 and
            all(tr[k] == emitted[k] for k in ("archive_bytes", "archive_sha256")) and
            isinstance(tr.get("directories"), dict), "missing bound directory or transport evidence")
    # Publish a nonempty recovery result only after the entire archive has been
    # validated and installed. POSIX rename cannot replace a nonempty target.
    with tempfile.TemporaryDirectory(prefix=".restore-", dir=dest.parent) as stage:
        recovered = Path(stage) / "complete"
        size = restore_stream(core, direct, ctx, emitted, tr, stream, recovered, a.reserve_bytes, a.restore_check)
        require(size == total and not stream.read(1) and not os.path.lexists(dest), "unexpected recovery extent or destination")
        os.rename(recovered, dest)
        core.sync_dir(dest.parent)
    print(json.dumps(dict(restored_members=len(ctx["members"]), restored_bytes=total, verified=True)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="op", required=True)
    exp = sub.add_parser("export-linux")
    exp.add_argument("--directory", type=Path, required=True)
    restore = sub.add_parser("restore-linux")
    for name in ("custody-tools", "directory", "restore-dir"):
        restore.add_argument("--" + name, type=Path, required=True)
    for name in ("context-sha256", "archive-sha256", "windows-receipt-sha256", "policy-sha256"):
        restore.add_argument("--" + name, required=True)
    restore.add_argument("--reserve-bytes", type=int, default=1 << 30)
    restore.add_argument("--restore-check", type=Path)
    stage = sub.add_parser("stage-receipt-linux")
    for name in ("custody-tools", "directory"):
        stage.add_argument("--" + name, type=Path, required=True)
    for name in ("context-sha256", "archive-sha256", "windows-receipt-sha256", "policy-sha256"):
        stage.add_argument("--" + name, required=True)
    rec = sub.add_parser("receive-windows")
    rec.add_argument("--reserve-bytes", type=int, default=1 << 30)
    rec.add_argument("command", nargs=argparse.REMAINDER)
    emit = sub.add_parser("emit-windows")
    emit.add_argument("--part", choices=("receipt","archive","recovery","verify"), required=True)
    emit.add_argument("--windows-receipt-sha256", required=True)
    for p in (exp, rec, emit):
        p.add_argument("--custody-tools", type=Path, required=True)
        p.add_argument("--receipt-sha256", required=True, help="trusted originating Linux custody receipt SHA-256")
        p.add_argument("--linux-transport-sha256")
    for p in (rec, emit):
        p.add_argument("--policy", type=Path, required=True)
        p.add_argument("--policy-sha256", required=True)
        p.add_argument("--snapshot", required=True)
        p.add_argument("--context-sha256", required=True)
        p.add_argument("--archive-sha256", required=True)
    a = parser.parse_args()
    core, direct = tools(a.custody_tools)
    {"export-linux": export_linux, "receive-windows": run_receiver, "emit-windows": emit_windows,
     "restore-linux": restore_linux, "stage-receipt-linux": stage_receipt_linux}[a.op](a, core, direct)


if __name__ == "__main__":
    main()
