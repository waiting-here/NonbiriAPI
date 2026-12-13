"""Optional physical repack of an already normalized, unstarted upgrade result."""
import contextlib
import hashlib
from itertools import zip_longest
import os
from pathlib import Path
import shutil
import sqlite3
import time

from common import BLOCK, digest, identity, load, publish, require, snapshot, sync_dir


# These implicit rowids survive a transaction as cursors, watermarks or ordering.
# Do not rely on the SQLite build preserving them as a side effect of an index.
ROW_KEYS = {
    "audit_access_events": "id",
    "inactivity_runs": "id",
    "inactivity_audits": "id",
    "reward_campaigns": "id",
    "model_pair_catalog": "endpoint_key_id,normalized_model_id",
    "image_capability_snapshots": "id",
    "game_bluewhale_sessions": "id",
}
SCRATCH = "compact.db"
READY = "compact.json"


class Budget:
    def __init__(self, job, seconds, reserve):
        self.job, self.reserve = job, reserve
        self.start = time.monotonic()
        self.end = self.start + seconds
        self.next_probe = 0
        self.failure = None

    def check(self, need=0):
        now = time.monotonic()
        require(now < self.end, "compaction timed out")
        if need or now >= self.next_probe:
            require(shutil.disk_usage(self.job).free >= self.reserve + need,
                    "compaction would consume the disk reserve")
            self.next_probe = now + 0.2

    def progress(self):
        try:
            self.check()
        except (OSError, ValueError) as err:
            self.failure = err
            return 1
        return 0

    def sha(self, path):
        h = hashlib.sha256()
        with path.open("rb") as src:
            for block in iter(lambda: src.read(BLOCK), b""):
                self.check()
                h.update(block)
        return h.hexdigest()


@contextlib.contextmanager
def reader(path, budget):
    with contextlib.closing(sqlite3.connect(path.as_uri() + "?immutable=1&mode=ro", uri=True, timeout=0)) as db:
        db.set_progress_handler(budget.progress, 10000)
        try:
            yield db
        except sqlite3.Error as err:
            if budget.failure:
                raise budget.failure from err
            raise


def compare(left, right, table, keys):
    query = "SELECT rowid," + keys + " FROM " + table + " ORDER BY rowid"
    count = 0
    for before, after in zip_longest(left.execute(query), right.execute(query)):
        require(before == after, "compaction changed rowids in " + table)
        count += 1
    return count


def metadata(db, target):
    for name in ("application_id", "user_version"):
        require(db.execute("PRAGMA " + name).fetchone() == (target[name],), "unexpected SQLite " + name)
    require(db.execute("SELECT version,release FROM schema_state WHERE id=1").fetchone()
            == (target["schema_version"], target["database_release"]), "unexpected application schema")
    return (
        [db.execute("PRAGMA " + key).fetchone()[0] for key in ("page_size", "encoding", "auto_vacuum")],
        db.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name").fetchall(),
        db.execute("SELECT name,seq FROM sqlite_sequence ORDER BY name,seq").fetchall(),
    )


def inputs(job, bind):
    return dict(binding=bind, apply_sha256=digest(job / "apply.json"),
                normalized_sha256=digest(job / "normalized.json"))


def verified(job, bind, candidate=None):
    record = load(job / READY)
    require(record["kind"] == "dual-upgrade-compact-v1" and record["input"] == inputs(job, bind)
            and record["input"] == load(job / "compact-intent.json"),
            "compaction receipt differs from this conversion")
    if candidate is None:
        require(identity(job / SCRATCH) == record["state"], "compacted database changed before packing")
    else:
        require(candidate["compact_sha256"] == digest(job / READY)
                and candidate["raw_sha256"] == record["raw_sha256"]
                and candidate["raw_bytes"] == record["state"][2],
                "candidate differs from the verified compaction")
    return record


def discard_scratch(job, bind):
    # Only this stage's files under the private job. Never follow a path from
    # a receipt or remove a sidecar of either prepared database.
    intent = job / "compact-intent.json"
    if not intent.exists():
        return
    # A failed optional stage must not block sealing the normalized database.
    # Leave unrecognized files in place for the operator.
    try:
        if load(intent) != inputs(job, bind):
            return
        if (job / READY).exists():
            if not (job / SCRATCH).exists():
                return
            verified(job, bind)
            scratch = [job / SCRATCH]
        else:
            scratch = [job / (SCRATCH + s) for s in ("-journal", "-wal", "-shm", "")]
            scratch = [path for path in scratch if os.path.lexists(path)]
            for path in scratch:
                identity(path)
    except (ValueError, KeyError, TypeError, OSError):
        return
    for path in scratch:
        path.unlink()
    sync_dir(job)


def compact(job, bind, source, seconds, reserve):
    budget = Budget(job, seconds, reserve)
    dest = job / SCRATCH
    if (job / READY).exists():
        return verified(job, bind)
    discard_scratch(job, bind)
    require(not any(os.path.lexists(job / (SCRATCH + s)) for s in ("", "-wal", "-shm", "-journal")),
            "unrecognized compaction files")
    evidence = inputs(job, bind)
    context = Path(load(job / "job.json")["custody"]) / "context.json"
    require(digest(context) == bind["context_sha256"], "source context changed")
    target = load(context)["target_schema"]
    require((target["schema_version"], target["database_release"], target["manifest_hash"])
            == (bind["target_version"], bind["target_release"], bind["target_manifest"]),
            "target metadata differs from the conversion")
    publish(job / "compact-intent.json", evidence)
    try:
        with reader(source, budget) as before:
            original = metadata(before, target)
            pages = before.execute("PRAGMA page_count").fetchone()[0]
            free = before.execute("PRAGMA freelist_count").fetchone()[0]
            page_size = original[0][0]
            budget.check((pages - free) * page_size)
            source_sha = budget.sha(source)
            before.execute("PRAGMA synchronous=FULL")
            before.execute("VACUUM INTO ?", (str(dest),))
            require(not any(os.path.lexists(job / (SCRATCH + s)) for s in ("-wal", "-journal", "-shm")),
                    "compacted database is not standalone")
            dest.chmod(0o400)
            with dest.open("rb") as out:
                os.fsync(out.fileno())
            sync_dir(job)
            state = identity(dest)
            with reader(dest, budget) as after:
                require(metadata(after, target) == original, "compaction changed the catalog, settings or sequences")
                require(after.execute("PRAGMA page_count").fetchone()[0] * page_size == state[2],
                        "compacted database length mismatch")
                require(after.execute("PRAGMA quick_check").fetchone() == ("ok",),
                        "compacted database failed quick_check")
                checked = {name: compare(before, after, name, keys) for name, keys in ROW_KEYS.items()}
        raw_sha = budget.sha(dest)
        budget.check()
        require(state == identity(dest) and snapshot(source.parent) == load(job / "normalized.json")["state"]
                and evidence == inputs(job, bind), "compaction input or output changed")
        record = dict(kind="dual-upgrade-compact-v1", input=evidence, state=state, raw_sha256=raw_sha,
                      source_sha256=source_sha, source_bytes=pages * page_size, free_bytes=free * page_size,
                      sqlite=sqlite3.sqlite_version, checked_rows=checked,
                      elapsed_seconds=round(time.monotonic() - budget.start, 3))
        publish(job / READY, record)
        return record
    finally:
        if not (job / READY).exists():
            discard_scratch(job, bind)
