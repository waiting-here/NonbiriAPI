"""Seal an offline conversion and verify the exact bytes delivered to an operator."""
import contextlib
import hashlib
import os
import shutil
import sqlite3
import zlib

from common import BLOCK, DB, digest, identity, load, lock, private_dir, publish, require, snapshot, sync_dir


class ReceiveSink:
    """Keep the operator's reserve even if another writer takes space mid-transfer."""

    def __init__(self, output, reserve):
        self.output = output
        self.reserve = reserve

    def write(self, data):
        require(shutil.disk_usage(self.output.name).free >= self.reserve + len(data), "receiving reserve reached")
        require(self.output.write(data) == len(data), "short receive write")


def scan(stream, c, raw_out=None, packed_out=None):
    raw, packed = hashlib.sha256(), hashlib.sha256()
    nraw = nwire = 0
    decoder = zlib.decompressobj(31)
    for block in iter(lambda: stream.read(BLOCK), b""):
        nwire += len(block)
        require(nwire <= c["gzip_bytes"] and not decoder.eof, "extra compressed data")
        packed.update(block)
        if packed_out:
            packed_out.write(block)
        while block:
            data = decoder.decompress(block, BLOCK)
            block = decoder.unconsumed_tail
            nraw += len(data)
            require(not decoder.unused_data and nraw <= c["raw_bytes"], "unexpected expanded data")
            raw.update(data)
            if raw_out:
                raw_out.write(data)
    require(decoder.eof and nwire == c["gzip_bytes"] and nraw == c["raw_bytes"]
            and raw.hexdigest() == c["raw_sha256"] and packed.hexdigest() == c["gzip_sha256"],
            "truncated or mismatched candidate")


def normalize(db, bind):
    journal, wal, shm = [db.with_name(DB + suffix) for suffix in ("-journal", "-wal", "-shm")]
    require(not journal.exists() or identity(journal)[2] == 0, "unsettled target journal")
    if wal.exists() and identity(wal)[2]:
        with contextlib.closing(sqlite3.connect(db.as_uri() + "?mode=rw", uri=True, timeout=0)) as con:
            require(con.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone() == (0, 0, 0), "unsettled target WAL")
    for path in (journal, wal, shm):
        if path.exists():
            require(identity(path)[2] == 0 or path == shm, "remaining target recovery file")
            path.unlink()
    with contextlib.closing(sqlite3.connect(db.as_uri() + "?immutable=1&mode=ro", uri=True)) as con:
        require(con.execute("SELECT version, release FROM schema_state WHERE id=1").fetchone()
                == (bind["target_version"], bind["target_release"]), "standalone target differs")
    db.chmod(0o400)
    with db.open("rb") as stream:
        os.fsync(stream.fileno())
    sync_dir(db.parent)


def seal(job, bind, conversion):
    db = job / "convert/database" / DB
    normalized = job / "normalized.json"
    if not normalized.exists():
        require(snapshot(db.parent) == conversion["database_state"], "converted files changed before sealing")
        normalize(db, bind)
        publish(normalized, dict(binding=bind, state=snapshot(db.parent)))
    norm = load(normalized)
    require(norm["binding"] == bind and norm["state"] == snapshot(db.parent) and set(norm["state"]) == {DB},
            "normalized target changed")
    receipt = job / "candidate.json"
    pack = job / "candidate.db.gz"
    if receipt.exists():
        checked_candidate(job, bind)
        return
    # Partial or unacknowledged packages can be regenerated from the sealed target.
    temp = job / "candidate.db.gz.partial"
    if temp.exists():
        identity(temp)
        temp.unlink()
    raw_hash, packed_hash = hashlib.sha256(), hashlib.sha256()
    compressor = zlib.compressobj(1, zlib.DEFLATED, 31)
    with temp.open("xb") as out, db.open("rb") as source:
        for block in iter(lambda: source.read(BLOCK), b""):
            raw_hash.update(block)
            data = compressor.compress(block)
            packed_hash.update(data)
            out.write(data)
        data = compressor.flush()
        packed_hash.update(data)
        out.write(data)
        os.fchmod(out.fileno(), 0o400)
        out.flush()
        os.fsync(out.fileno())
    c = dict(binding=bind, kind="dual-upgrade-candidate-v1", converter_stdout_sha256=conversion["stdout_sha256"],
             raw_bytes=norm["state"][DB][2], raw_sha256=raw_hash.hexdigest(), gzip_bytes=temp.stat().st_size,
             gzip_sha256=packed_hash.hexdigest(), archive_name=pack.name, service_started=False)
    with temp.open("rb") as stream:
        scan(stream, c)
    require(norm["state"] == snapshot(db.parent), "target changed during compression")
    os.replace(temp, pack)
    sync_dir(job)
    publish(receipt, c)
    publish(job / "packed-state.json", dict(candidate_sha256=digest(receipt), state=identity(pack)))


def checked_candidate(job, bind):
    c = load(job / "candidate.json")
    require(c["kind"] == "dual-upgrade-candidate-v1" and c["binding"] == bind and c["service_started"] is False
            and load(job / "normalized.json")["state"] == snapshot(job / "convert/database"),
            "sealed candidate no longer matches its source job")
    path = job / "candidate.db.gz"
    state = job / "packed-state.json"
    proof = dict(candidate_sha256=digest(job / "candidate.json"), state=identity(path))
    if not state.exists():
        with path.open("rb") as stream:
            scan(stream, c)
        publish(state, proof)
    require(load(state) == proof, "sealed package identity changed")
    return c


def receive(store, candidate, csha, stream, reserve):
    store = private_dir(store)
    require(reserve >= 0, "negative receiving reserve")
    require(digest(candidate) == csha, "candidate declaration differs from trusted digest")
    c = load(candidate)
    require(c["kind"] == "dual-upgrade-candidate-v1" and c["service_started"] is False, "unexpected candidate kind")
    with lock(store, "receive"):
        intent = store / "receive-intent.json"
        if not intent.exists():
            require({p.name for p in store.iterdir()} <= {"receive.lock", "candidate.json"},
                    "select an unused receiving directory without another job or candidate package")
        publish(intent, dict(binding=c["binding"], candidate_sha256=csha))
        publish(store / "candidate.json", candidate.read_bytes())
        part = store / "candidate.db.gz.partial"
        pack = store / "candidate.db.gz"
        receipt = store / "received.json"
        if not pack.exists():
            require(not receipt.exists(), "received file missing")
            if part.exists():
                identity(part)
                part.unlink()
            require(shutil.disk_usage(store).free >= reserve + c["gzip_bytes"],
                    "insufficient space for received target")
            with part.open("xb") as out:
                scan(stream, c, packed_out=ReceiveSink(out, reserve))
                os.fchmod(out.fileno(), 0o400)
                out.flush()
                os.fsync(out.fileno())
            # The stream already proved both lengths and digests. An exact
            # readback of the packed bytes proves the same expansion on disk.
            require(identity(part)[2] == c["gzip_bytes"] and digest(part) == c["gzip_sha256"],
                    "received file differs from sealed bytes")
            os.replace(part, pack)
            sync_dir(store)
        elif not receipt.exists():
            # A crash after rename left no durable proof of the raw contents.
            with pack.open("rb") as source:
                scan(source, c)
        if not receipt.exists():
            require(shutil.disk_usage(store).free >= reserve, "receiving reserve reached")
        publish(receipt, dict(kind="dual-upgrade-received-v1", binding=c["binding"],
                              candidate_sha256=csha, state=identity(pack), raw_sha256=c["raw_sha256"],
                              gzip_sha256=c["gzip_sha256"]))
