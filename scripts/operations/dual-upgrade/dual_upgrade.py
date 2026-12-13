#!/usr/bin/env python3
"""Explicit offline operators for a two-copy NonbiriAPI upgrade."""
import argparse
import json
import os
import re
import sqlite3
from pathlib import Path
import subprocess
import sys
import time

from boot import boot, verify_boot
from candidate import checked_candidate, receive, seal, seal_status
from common import DB, canonical, digest, identity, load, lock, private_dir, publish, require, safe_env, small, snapshot
from source import custody, prepare, REC


def verify_inputs(job, info, role, audit_retry=False):
    folder = job / role
    db_dir = folder / "database"
    expected = info["copies"][role]
    for name, saved in expected.items():
        path = folder / name
        if audit_retry and name == "database/" + DB + "-shm":
            continue  # SQLite's read-lock index has no durable source content.
        if audit_retry and name == "database/" + DB + "-wal" and saved[2] == 0 and not os.path.lexists(path):
            continue  # Closing the last reader can remove an empty WAL.
        actual = identity(path)
        require(actual == saved or (actual[2] == saved[2] and digest(path) == info["members"][name]["sha256"]),
                "prepared source member changed: " + name)
    for name in snapshot(db_dir):
        if "database/" + name not in expected:
            require(audit_retry and (name == DB + "-shm" or (name == DB + "-wal" and identity(db_dir / name)[2] == 0)),
                    "unexpected SQLite sidecar")
    require(digest(job / REC) == info["binding"]["custody_sha256"], "source custody evidence changed")


def check_result(result, bind, action):
    require(result["status"] == ("converted" if action == "apply" else "ready")
            and result["source_schema_version"] == bind["source_version"]
            and result["target_schema_version"] == bind["target_version"]
            and result["target_manifest_hash"] == bind["target_manifest"] and result["tool"] == bind["tool"],
            "converter stdout does not attest the selected transition")


def proof(job, bind, action):
    v = load(job / (action + ".json"))
    stdout = job / (action + "-stdout.json")
    require(v["binding"] == bind and v["action"] == action and v["exit"] == 0
            and digest(stdout) == v["stdout_sha256"], "converter evidence refers to another job or output")
    check_result(load(stdout), bind, action)
    return v


def run_converter(job, info, args, lock_fd):
    action = args.action
    role = "convert" if action == "apply" else "audit"
    folder = job / role
    bind = info["binding"]
    if (job / (action + ".json")).exists():
        proof(job, bind, action)
        return
    intent = job / (action + "-intent.json")
    if action == "apply":
        require(not intent.exists(), "previous apply lacks a durable success receipt; preserve the job, inspect the stopped source")
    verify_inputs(job, info, role, audit_retry=action == "check" and intent.exists())
    binary = Path(info["converter"])
    require(digest(binary) == bind["converter_sha256"], "converter executable changed")
    argsv = [binary, "--" + action, "--timeout", args.timeout, "--database", folder / "database" / DB]
    if action == "check" and args.resume_audit:
        argsv += ["--resume-audit", "--audit-config", folder / "config/admin.env", "--audit-seal", job / REC]
    publish(intent, dict(binding=bind, action=action))
    started = time.monotonic()
    with (job / (action + ".log")).open("ab") as log:
        result = subprocess.run(argsv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=log,
                                env=safe_env(folder, folder / "config/master.key"), cwd=folder, pass_fds=(lock_fd,))
    result.check_returncode()
    output = json.loads(result.stdout)
    check_result(output, bind, action)
    if action == "check" and args.resume_audit:
        require(re.fullmatch("[0-9a-f]{64}", output.get("audit_identity", "")), "missing resumable audit identity")
    if action == "check":
        verify_inputs(job, info, role, audit_retry=True)
    stdout = job / (action + "-stdout.json")
    publish(stdout, result.stdout)
    publish(job / (action + ".json"), dict(binding=bind, action=action, exit=result.returncode,
                                          elapsed_seconds=round(time.monotonic() - started, 3),
                                          database_state=snapshot(folder / "database"), stdout_sha256=digest(stdout)))


def verify_received(r, c, csha):
    require(r["kind"] == "dual-upgrade-received-v1" and r["binding"] == c["binding"]
            and r["candidate_sha256"] == csha and r["raw_sha256"] == c["raw_sha256"]
            and r["gzip_sha256"] == c["gzip_sha256"], "receiver accepted another job or candidate")


def authorize(job, info, args):
    bind = info["binding"]
    audit = proof(job, bind, "check")
    conversion = proof(job, bind, "apply")
    c = checked_candidate(job, bind)
    csha = digest(job / "candidate.json")
    require(c["converter_stdout_sha256"] == conversion["stdout_sha256"], "seal and conversion differ")
    verify_boot(load(job / "boot-copy.json"), bind, csha)
    received = canonical(args.received)
    require(digest(received) == args.received_sha, "returned receipt differs from authenticated receiver")
    verify_received(load(received), c, csha)
    folder = Path(info["custody"])
    custody(folder, bind["custody_sha256"])
    require(identity(folder / "source.tar.gz", private=False) == info["archive_state"], "original recovery set changed")
    out = dict(kind="dual-upgrade-install-authorization-v1", binding=bind, candidate_sha256=csha,
               check_sha256=digest(job / "check.json"), check_stdout_sha256=audit["stdout_sha256"],
               apply_sha256=digest(job / "apply.json"), converter_stdout_sha256=conversion["stdout_sha256"],
               boot_copy_sha256=digest(job / "boot-copy.json"), received_sha256=args.received_sha)
    publish(job / "authorization.json", out)


def admit(store, args):
    store = private_dir(store)
    auth = canonical(args.authorization)
    require(digest(auth) == args.authorization_sha, "authorization differs from trusted operator handoff")
    c = load(store / "candidate.json")
    csha = digest(store / "candidate.json")
    a = load(auth)
    r = load(store / "received.json")
    verify_received(r, c, csha)
    require(a["kind"] == "dual-upgrade-install-authorization-v1" and a["binding"] == c["binding"]
            and c["binding"]["job"] == args.job_id
            and c["binding"]["custody_sha256"] == args.custody_sha and csha == a["candidate_sha256"]
            and a["received_sha256"] == digest(store / "received.json")
            and a["converter_stdout_sha256"] == c["converter_stdout_sha256"], "authorization differs")
    if r.get("storage") == "expanded-only":
        from expanded_receive import check_staged
        check_staged(r, c, csha, args.keep_expanded)
    else:
        require(args.keep_expanded is None and identity(store / "candidate.db.gz") == r["state"],
                "received package differs")
    print(csha)


def main(argv=None):
    os.umask(0o077)
    p = argparse.ArgumentParser(description=__doc__)
    groups = p.add_subparsers(dest="action", required=True)
    for name in ("prepare", "check", "apply", "seal", "boot", "receive", "authorize", "admit"):
        sub = groups.add_parser(name)
        sub.add_argument("job", type=Path, metavar="STORE" if name in ("receive", "admit") else "JOB")
        if name == "prepare":
            for key in ("custody", "custody-sha", "target-commit", "converter", "converter-sha", "server", "server-sha"):
                sub.add_argument("--" + key, required=True)
            sub.add_argument("--verified-pair", type=Path, help="private copies staged by the verified archive receiver")
            sub.add_argument("--pair-sha", help="SHA-256 of pair.json from that receiver")
        if name in ("check", "apply"):
            sub.add_argument("--timeout", default="110m" if name == "check" else "45m")
        if name == "check":
            sub.add_argument("--resume-audit", action="store_true")
        if name == "seal":
            mode = sub.add_mutually_exclusive_group()
            mode.add_argument("--compact", action="store_true", help="repack a separate copy before sealing")
            mode.add_argument("--status", action="store_true", help="show progress without modifying this job")
            sub.add_argument("--timeout-seconds", type=int, help="compaction time budget (default 1800)")
            sub.add_argument("--reserve-bytes", type=int, help="keep this much free while compacting and packing (default 1 GiB)")
        if name == "boot":
            sub.add_argument("--timeout-seconds", type=int, default=600)
        if name == "receive":
            sub.add_argument("--candidate", type=Path, required=True)
            sub.add_argument("--candidate-sha", required=True)
            sub.add_argument("--expand-in", type=Path, help="owner-only staging parent on the database volume")
            sub.add_argument("--expanded-only", action="store_true",
                             help="store only the verified raw database for same-volume keep installation")
            sub.add_argument("--reserve-bytes", type=int, default=1 << 30)
        if name == "authorize":
            sub.add_argument("--received", type=Path, required=True)
            sub.add_argument("--received-sha", required=True)
        if name == "admit":
            sub.add_argument("--keep-expanded", type=Path, help="verified raw path supplied by the keep installer")
            sub.add_argument("--job-id", required=True)
            sub.add_argument("--authorization", type=Path, required=True)
            sub.add_argument("--authorization-sha", required=True)
            sub.add_argument("--custody-sha", required=True)
    args = p.parse_args(argv)
    if args.action == "prepare":
        prepare(args)
        return
    if args.action == "receive":
        require(not args.expanded_only or args.expand_in, "--expanded-only requires --expand-in")
        if args.expand_in:
            from expanded_receive import receive_expanded
            receive_expanded(args.job, args.candidate, args.candidate_sha, sys.stdin.buffer, args.expand_in,
                             args.reserve_bytes, expanded_only=args.expanded_only)
        else:
            receive(args.job, args.candidate, args.candidate_sha, sys.stdin.buffer, args.reserve_bytes)
        return
    if args.action == "admit":
        admit(args.job, args)
        return
    job = private_dir(args.job)
    info = load(job / "job.json")
    bind = info["binding"]
    if args.action == "seal":
        require(args.compact or args.timeout_seconds is None and args.reserve_bytes is None,
                "seal budgets apply only with --compact")
        if args.status:
            print(json.dumps(seal_status(job, bind), sort_keys=True))
            return
    stage = "convert" if args.action in ("apply", "seal") else args.action
    with lock(job, stage) as fd:
        if args.action in ("apply", "check"):
            run_converter(job, info, args, fd)
        elif args.action == "seal":
            seal(job, bind, proof(job, bind, "apply"), compact=args.compact,
                 timeout=1800 if args.timeout_seconds is None else args.timeout_seconds,
                 reserve=(1 << 30) if args.reserve_bytes is None else args.reserve_bytes)
        elif args.action == "boot":
            boot(job, info, fd, args.timeout_seconds)
        elif args.action == "authorize":
            authorize(job, info, args)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, RuntimeError, sqlite3.Error, subprocess.SubprocessError) as error:
        sys.exit(str(error))
