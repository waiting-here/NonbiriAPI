"""Small durable records and private files shared by the offline operators."""
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile


BLOCK = 1024 * 1024
DB = "nonbiriapi.db"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def canonical(path):
    path = Path(path).absolute()
    require(path.resolve() == path, "select a canonical path without symlinks")
    return path


def private_dir(path):
    path = canonical(path)
    info = path.stat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and not info.st_mode & 0o077, "expected an owner-only directory")
    return path


def identity(path, private=True):
    s = canonical(path).stat()
    require(stat.S_ISREG(s.st_mode) and s.st_nlink == 1, "expected a single-link regular file")
    if private:
        require(s.st_uid == os.geteuid() and not s.st_mode & 0o077, "expected an owner-only file")
    return [s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns]


def small(path):
    require(identity(path, private=False)[2] <= 1024 * 1024, "oversized receipt")
    return path.read_bytes()


def load(path):
    return json.loads(small(path))


def encoded(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode()


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish(path, data):
    if not isinstance(data, bytes):
        data = encoded(data)
    if path.exists():
        require(small(path) == data, "existing evidence differs: " + path.name)
        return
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        scratch = Path(temp.name)
        try:
            temp.write(data)
            temp.flush()
            os.fsync(temp.fileno())
            # All writers to this path share a stage lock or a newly created job.
            # Atomic rename also avoids a stranded two-link receipt on SIGKILL.
            os.replace(scratch, path)
        finally:
            scratch.unlink(missing_ok=True)
    sync_dir(path.parent)


@contextlib.contextmanager
def lock(folder, name):
    with (folder / (name + ".lock")).open("ab") as file:
        fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        # An orphaned converter must hold this until it really exits.
        yield file.fileno()


def snapshot(folder):
    return {p.name: identity(p) for p in folder.iterdir() if p.name in
            (DB, DB + "-wal", DB + "-shm", DB + "-journal")}


def safe_env(folder, key):
    env = dict(PATH="/usr/bin:/bin", TMPDIR=str(folder), SQLITE_TMPDIR=str(folder),
               NONBIRI_MASTER_KEY_FILE=str(key))
    for name in ("GOMAXPROCS", "GOMEMLIMIT", "LD_LIBRARY_PATH"):
        if os.environ.get(name):
            env[name] = os.environ[name]
    return env
