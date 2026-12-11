#!/usr/bin/env python3
"""Private rehearsal relay with independent pacing on each live pipe."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time


def pump(source, destination, rate, counters, key):
    transferred = 0
    next_output = time.monotonic()
    try:
        while data := os.read(source.fileno(), 65536):
            if rate:
                next_output = max(time.monotonic(), next_output) + len(data) / rate
                time.sleep(max(0, next_output-time.monotonic()))
            view = memoryview(data)
            while view:
                count = os.write(destination.fileno(), view)
                transferred += count
                view = view[count:]
    finally:
        counters[key] = transferred
        destination.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--up", type=int, required=True, help="bytes/sec, 0 for unlimited")
    parser.add_argument("--down", type=int, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("sender", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.sender[1:] if args.sender[:1] == ["--"] else args.sender
    if min(args.up, args.down) < 0 or not command:
        parser.error("nonnegative rates and a sender command required")
    os.umask(0o077)
    counters = {}
    errors = []
    proc = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)

    def relay(*args):
        try:
            pump(*args)
        except (OSError, ValueError):
            errors.append(True)
            proc.kill()

    upload = threading.Thread(target=relay, args=(sys.stdin.buffer, proc.stdin, args.up, counters, "upload_bytes"))
    upload.start()
    try:
        relay(proc.stdout, sys.stdout.buffer, args.down, counters, "download_bytes")
        rc = proc.wait()
        upload.join()
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait()
        proc.stdout.close()
    with args.report.open("x") as out:
        json.dump(dict(counters, sender_exit=rc, relay_success=not errors), out)
        out.flush()
        os.fsync(out.fileno())
    return rc if rc else int(bool(errors))


if __name__ == "__main__":
    sys.exit(main())
