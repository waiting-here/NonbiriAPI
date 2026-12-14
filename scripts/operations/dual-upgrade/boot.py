"""Run the target server only on a freshly inflated copy in an isolated Linux network."""
import contextlib
import http.client
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import tempfile
import time

from candidate import checked_candidate, scan
from common import DB, digest, load, publish, require, safe_env


def server_run(folder, executable, key, deadline, lock_fd=None):
    require(os.stat("/proc/self/ns/net").st_ino != os.stat("/proc/1/ns/net").st_ino
            and {name for _, name in socket.if_nameindex()} == {"lo"},
            "run boot in a private loopback network namespace")
    hosts = ["127.0.0.1", "127.0.0.2"]
    with socket.socket() as sock:
        sock.bind((hosts[0], 0))
        port = sock.getsockname()[1]
    env = safe_env(folder, key)
    env.update(NONBIRI_DB_PATH=str(folder / DB), NONBIRI_LISTEN_ADDR=f"127.0.0.1:{port}",
               NONBIRI_ADMIN_USERNAME="rehearsal", NONBIRI_ADMIN_PASSWORD=secrets.token_urlsafe(32),
               NONBIRI_DISCORD_CLIENT_ID="123", NONBIRI_DISCORD_CLIENT_SECRET=secrets.token_urlsafe(32),
               NONBIRI_SITE_BASE_URL="https://" + hosts[0], NONBIRI_ADMIN_HOST=hosts[1])
    statuses = {}
    with (folder / "startup.log").open("ab") as log:
        child = subprocess.Popen([executable], cwd=folder, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                 pass_fds=() if lock_fd is None else (lock_fd,))
        try:
            end = time.monotonic() + deadline
            for host in hosts:
                while time.monotonic() < end:
                    require(child.poll() is None, "private server exited before ready")
                    try:
                        with contextlib.closing(http.client.HTTPConnection(hosts[0], port, timeout=2)) as conn:
                            conn.request("GET", "/readyz", headers={"Host": host, "X-Forwarded-Proto": "https"})
                            resp = conn.getresponse()
                            if resp.status == 200 and json.loads(resp.read(65536)).get("status") == "ready":
                                statuses[host] = resp.status
                                break
                    except (OSError, ValueError):
                        pass
                    time.sleep(0.25)
                else:
                    raise ValueError("private server readiness timed out")
        finally:
            child.terminate()
            try:
                child.wait(timeout=45)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
                raise
        require(child.returncode == 0, "private server shutdown failed")
    return dict(host_status=statuses, server_exit=child.returncode)


def boot(job, info, lock_fd, timeout):
    bind = info["binding"]
    c = checked_candidate(job, bind)
    server = Path(info["server"])
    key = job / "convert/config/master.key"
    require(digest(server) == bind["server_sha256"] and digest(key) == info["members"]["config/master.key"]["sha256"],
            "startup binary or key changed")
    output = job / "boot-copy.json"
    csha = digest(job / "candidate.json")
    if output.exists():
        verify_boot(load(output), bind, csha)
        return
    with tempfile.TemporaryDirectory(prefix="boot-", dir=job) as tmp:
        folder = Path(tmp)
        with (job / c["archive_name"]).open("rb") as stream, (folder / DB).open("xb") as out:
            scan(stream, c, raw_out=out)
        try:
            evidence = server_run(folder, server, key, timeout, lock_fd)
        finally:
            if (folder / "startup.log").exists():
                shutil.copyfile(folder / "startup.log", job / "boot-last.log")
    checked_candidate(job, bind)
    publish(output, dict(kind="dual-upgrade-boot-v1", binding=bind, candidate_sha256=csha, **evidence))


def verify_boot(proof, bind, csha):
    require(proof["kind"] == "dual-upgrade-boot-v1" and proof["binding"] == bind and proof["candidate_sha256"] == csha
            and proof["host_status"] == {"127.0.0.1": 200, "127.0.0.2": 200} and proof["server_exit"] == 0,
            "missing two-site boot acceptance for this candidate")
