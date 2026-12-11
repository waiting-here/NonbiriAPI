#!/usr/bin/env python3
"""Compare canonical full and delta custody against one trusted stopped seal on Linux."""
import argparse
import io
import json
import math
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import subprocess
import sys
import time
import seed


def restore(core, direct, bundle, expected_receipt, folder, reserve, probe):
    """Restore to a new root, never to the original absolute manifest paths."""
    _, context, seal = direct.load_seal(core, bundle)
    emitted = direct.load_emission(core, bundle, context, seal)
    receipt = direct.custody_binding(core, bundle, context, seal, emitted,
                                     bundle / "source.local-custody.json", expected_receipt)
    transport_path = bundle / "transport.json"
    core.private_file(transport_path)
    seed.require(core.digest(transport_path) == receipt["seed_transport_sha256"],
                 "restoration directory metadata differs from acknowledged custody")
    header = core.load(transport_path)
    archive = bundle / "source.tar.gz"
    identity = core.private_file(archive)
    seed.require(identity == receipt["local_archive_identity"], "acknowledged archive identity differs")
    with archive.open("rb") as incoming:
        count = restore_stream(core, direct, context, emitted, header, incoming, folder, reserve, probe)
    seed.require(core.private_file(archive) == identity, "archive changed during restore")
    return count


def restore_stream(core, direct, context, emitted, header, incoming, folder, reserve, probe):
    """Restore the accepted stream into a fresh private root, including its directory metadata."""
    folder.mkdir(mode=0o700)
    paths = context["paths"]
    config = {"admin.env": "environment", "master.key": "key", "nonbiriapi.service": "unit"}
    sources = {}
    for member in context["members"]:
        group, leaf = member.split("/")
        if group == "config":
            sources[member] = Path(paths[config[leaf]])
        else:
            sources[member] = Path(paths[{"database": "database", "previous-release": "release"}[group]]) / leaf
    directory_modes = header["directories"]
    for name in context["members"]:
        (folder / name).parent.mkdir(mode=0o700, parents=True, exist_ok=True)

    def sink(name):
        return (folder / name).open("xb")

    observed = direct.HashReader(core, incoming, emitted["archive_bytes"])
    core.verify_archive(observed, context, sink=sink, reserve=reserve)
    seed.require(observed.count == emitted["archive_bytes"] and observed.sha.hexdigest() == emitted["archive_sha256"],
                 "restored archive differs from its accepted emission")
    for name, member in context["members"].items():
        path = folder / name
        core.apply_permissions(path, member["uid"], member["gid"], member["mode"])
        info = path.stat()
        seed.require((info.st_size, info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode), core.digest(path))
                     == (member["size"], member["uid"], member["gid"], member["mode"], member["sha256"]),
                     "restored member differs")
    # Config, key and unit can belong to different original parent directories.
    # Recreate that topology privately using distinct numbered parents, then
    # verify the mode/owner of each independently of the archive's logical names.
    private_layout = folder / "installed"
    private_layout.mkdir(mode=0o700)
    mapped = {}
    for name, path in sources.items():
        parent = str(path.parent)
        if parent not in mapped:
            mapped[parent] = private_layout / str(len(mapped))
            mapped[parent].mkdir(mode=0o700)
        os.rename(folder / name, mapped[parent] / path.name)
    for parent, path in mapped.items():
        owner = directory_modes[parent]
        core.apply_permissions(path, owner["uid"], owner["gid"], owner["mode"])
        got = path.stat()
        seed.require((got.st_uid, got.st_gid, stat.S_IMODE(got.st_mode)) ==
                     (owner["uid"], owner["gid"], owner["mode"]), "restored parent differs")
        seed.sync_dir(path)
    database = mapped[str(sources[seed.DB].parent)] / sources[seed.DB].name
    # The complete final WAL and SHM reside alongside this database. Report
    # pass/fail only; caller-provided aggregate checks may refer to private data.
    if probe:
        expectation = json.loads(probe.read_bytes())
        seed.require(isinstance(expectation["query"], str) and expectation["query"].lstrip().upper().startswith("SELECT "),
                     "restore check must be a read-only SELECT")
        db = sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)
        try:
            db.execute("PRAGMA query_only=ON")
            found = db.execute(expectation["query"], expectation.get("parameters", [])).fetchmany(2)
            seed.require(found == [tuple(expectation["expected_row"])], "independent restored-state check failed")
        finally:
            db.close()
    return sum(m["size"] for m in context["members"].values())


def accept_trial():
    # Only the local benchmark's private cloned seal receives this ACK. The
    # release controller owns any real stopped-service/lock/acceptance gate.
    p = argparse.ArgumentParser()
    p.add_argument("kit", type=Path)
    p.add_argument("cloned_seal", type=Path)
    args = p.parse_args(sys.argv[2:])
    os.umask(0o077)
    core, direct, _ = seed.helpers(args.kit)
    request = seed.get_record(sys.stdin.buffer)
    seed.require(not sys.stdin.buffer.read(1), "unexpected acknowledgement bytes")
    receipt = args.cloned_seal.parent / "trial-upload.json"
    core.save(receipt, request["receipt"])
    accepted = direct.accept_uploaded(core, args.cloned_seal, receipt, request["receipt_sha256"])
    direct.verify_bound(core, args.cloned_seal, *request["binding"])
    seed.put_record(sys.stdout.buffer, accepted)
    sys.stdout.buffer.flush()


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--custody-tools", required=True, type=Path)
    p.add_argument("--seal", required=True, type=Path)
    p.add_argument("--context-sha256", required=True)
    p.add_argument("--seed-dir", type=Path)
    p.add_argument("--seed-sha256", help="baseline digest supplied by the release controller")
    p.add_argument("--work-dir", required=True, type=Path, help="new directory in an existing root:root 0700 parent")
    p.add_argument("--modes", nargs="+", choices=seed.MODES, default=list(("full", "coarse", "pages")))
    p.add_argument("--up-bytes-per-second", type=int, default=0)
    p.add_argument("--down-bytes-per-second", type=int, default=0)
    p.add_argument("--reserve-bytes", type=int, default=1 << 30)
    p.add_argument("--seal-seconds", type=float, help="separately measured original stop-to-seal duration")
    p.add_argument("--restore-check", type=Path, help="optional local JSON with SELECT, parameters, expected_row")
    p.add_argument("--discard-measured-files", action="store_true",
                   help="after fsynced measurements remove only this mode's generated archive and restore directory")
    args = p.parse_args()
    seed.require(sys.platform == "linux" and os.geteuid() == 0, "Linux root required")
    seed.require(min(args.up_bytes_per_second, args.down_bytes_per_second, args.reserve_bytes) >= 0
                 and len(set(args.modes)) == len(args.modes), "invalid rates, reserve or repeated mode")
    seed.require(args.seal_seconds is None or math.isfinite(args.seal_seconds) and args.seal_seconds >= 0, "invalid seal time")
    os.umask(0o077)
    working = args.work_dir.absolute()
    seed.private_dir(working.parent)
    core, direct, _ = seed.helpers(args.custody_tools)
    original, context, sealed = direct.load_seal(core, args.seal)
    seed.require(sealed["context_sha256"] == args.context_sha256, "wrong stopped seal")
    direct.source_unchanged(core, context, sealed)
    protected = [original, Path(context["paths"]["database"]), Path(context["paths"]["release"])]
    if args.seed_dir:
        protected.append(seed.private_dir(args.seed_dir))
    seed.require(not any(working.is_relative_to(path) for path in protected),
                 "comparison directory overlaps the stopped input, seal or baseline")
    working.mkdir(mode=0o700)
    here = Path(__file__).resolve().parent
    common_archive = None
    for mode in args.modes:
        case = working / mode
        case.mkdir(mode=0o700)
        # Distinct acceptance journals per trial; only metadata is cloned.
        source_parent, local = case / "sender", case / "receiver"
        source_parent.mkdir(mode=0o700)
        local.mkdir(mode=0o700)
        snap = source_parent / original.name
        snap.mkdir(mode=0o700)
        for filename in ("context.json", "source.sealed.json"):
            core.save(snap / filename, core.load(original / filename))
        sender = [sys.executable, "-B", here / "seed.py", "send", "--custody-tools", args.custody_tools, "--directory", snap]
        relay = [sys.executable, "-B", here / "paced_transport.py", "--up", str(args.up_bytes_per_second),
                 "--down", str(args.down_bytes_per_second), "--report", case / "network.json", "--", *sender]
        bundle = local / snap.name
        command = [sys.executable, "-B", here / "seed.py", "receive", "--transfer", mode,
                   "--custody-tools", args.custody_tools, "--context-sha256", args.context_sha256,
                   "--directory", bundle, "--reserve-bytes", str(args.reserve_bytes)]
        if mode != "full":
            seed.require(args.seed_dir is not None, "delta modes require --seed-dir")
            command.extend(("--seed-dir", args.seed_dir))
            if args.seed_sha256:
                command.extend(("--seed-sha256", args.seed_sha256))
        print(f"{mode}: receive from sealed source", file=sys.stderr, flush=True)
        start = time.monotonic()
        result = json.loads(subprocess.check_output([*command, "--", *relay]))
        print(f"{mode}: send custody acknowledgement", file=sys.stderr, flush=True)
        receipt = core.load(bundle / "source.local-custody.json")
        binding = [context["source_commit"], context["target_commit"], args.context_sha256, result["archive_sha256"]]
        message = io.BytesIO()
        seed.put_record(message, dict(receipt=receipt, receipt_sha256=result["receipt_sha256"], binding=binding))
        ack_report = case / "ack-network.json"
        ack_cmd = [sys.executable, "-B", here / "paced_transport.py", "--up", str(args.up_bytes_per_second),
                   "--down", str(args.down_bytes_per_second), "--report", ack_report, "--", sys.executable,
                   "-B", here / "compare_transfer.py", "_accept_trial", args.custody_tools, snap]
        ack_bytes = subprocess.check_output(ack_cmd, input=message.getvalue())
        ack = seed.get_record(io.BytesIO(ack_bytes))
        seed.require(ack["custody_sha256"] == result["receipt_sha256"] and ack["archive_sha256"] == result["archive_sha256"]
                     and ack["context_sha256"] == args.context_sha256, "wrong custody acknowledgement")
        accepted = time.monotonic()
        network = core.load(case / "network.json")
        seed.require(network["relay_success"] and network["sender_exit"] == 0 and
                     network["upload_bytes"] == result["uploaded_bytes"] and
                     network["download_bytes"] == result["delta_wire_bytes"], "observed wire accounting differs")
        seed.require(common_archive in (None, result["archive_sha256"]), "same seal generated different canonical archive")
        common_archive = result["archive_sha256"]
        ack_wire = core.load(ack_report)
        seed.require(ack_wire["upload_bytes"] == len(message.getvalue()) and ack_wire["download_bytes"] == len(ack_bytes)
                     and ack_wire["sender_exit"] == 0 and ack_wire["relay_success"], "incomplete ACK transport")
        restored = case / "restored"
        print(f"{mode}: restore complete package independently", file=sys.stderr, flush=True)
        restored_bytes = restore(core, direct, bundle, result["receipt_sha256"], restored, args.reserve_bytes, args.restore_check)
        row = dict(mode=mode, context_sha256=args.context_sha256, archive_sha256=common_archive,
                   seal_to_custody_seconds=accepted-start, seal_seconds=args.seal_seconds,
                   stop_to_custody_seconds=None if args.seal_seconds is None else args.seal_seconds + accepted-start,
                   isolated_restore_seconds=time.monotonic()-accepted, restored_bytes=restored_bytes,
                   upload_bytes=network["upload_bytes"] + ack_wire["upload_bytes"],
                   download_bytes=network["download_bytes"] + ack_wire["download_bytes"],
                   ack_upload_bytes=ack_wire["upload_bytes"], ack_download_bytes=ack_wire["download_bytes"], receipt=result,
                   up_bytes_per_second=args.up_bytes_per_second, down_bytes_per_second=args.down_bytes_per_second)
        core.save(case / "measurement.json", row)
        if args.discard_measured_files:
            seed.require(restored.parent == case and bundle.parent == local and not bundle.is_symlink() and not restored.is_symlink(),
                         "unsafe generated paths")
            shutil.rmtree(restored)
            retired = case / "retired-receipt"
            os.rename(bundle, retired)
            seed.sync_dir(local)
            (retired / "source.tar.gz").unlink()
            seed.sync_dir(retired)
            seed.sync_dir(case)
        print(json.dumps(row, sort_keys=True), flush=True)


if __name__ == "__main__":
    if sys.argv[1:2] == ["_accept_trial"]:
        accept_trial()
    else:
        main()
