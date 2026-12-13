"""Verify a sealed gzip and stage its unstarted database in one pass."""
import os
from pathlib import Path
import shutil

from candidate import ReceiveSink, scan
from common import DB, canonical, digest, identity, load, lock, private_dir, publish, require, sync_dir


def durable(f):
    f.flush()
    os.fchmod(f.fileno(), 0o400)
    os.fsync(f.fileno())


def readback(path, size, sha):
    before = identity(path)
    require(before[2] == size and digest(path) == sha and identity(path) == before,
            "received file differs from sealed bytes")
    return before


def check_staged(receipt, candidate, csha, current):
    """Only a keep-capable installer may accept a receiver without a gzip."""
    require(current is not None, "expanded-only receipt requires the keep installer")
    raw = canonical(Path(receipt["expanded"]["path"]))
    state = receipt["expanded"]["state"]
    current = canonical(current)
    require(raw.name == "database" and raw.parent.name == "expanded-" + csha
            and state[2] == candidate["raw_bytes"], "wrong expanded candidate")
    if current == raw:
        require(identity(raw) == state, "expanded database changed before adoption")
    else:
        # A rename and the owner's mode restoration change ctime. The host
        # supplies only its registered install stage or the published DB.
        require(not os.path.lexists(raw) and current.name in ("candidate.part", DB)
                and identity(current, private=False)[:4] == state[:4],
                "adopted database differs from the received inode")


def receive_expanded(store, decl, csha, incoming, parent, reserve, *, expanded_only=False):
    store, parent = private_dir(store), private_dir(parent)
    require(digest(decl) == csha and reserve >= 0 and parent != store,
            "candidate or staging parameters differ")
    c = load(decl)
    require(c["kind"] == "dual-upgrade-candidate-v1" and c["service_started"] is False,
            "invalid candidate")
    tag = dict(binding=c["binding"], candidate_sha256=csha)
    if expanded_only:
        tag["storage"] = "expanded-only"
    with lock(store, "receive"), lock(parent, "expanded-receive"):
        rawdir = parent / ("expanded-" + csha)
        intent = store / "receive-intent.json"
        if not intent.exists():
            require({p.name for p in store.iterdir()} <= {"receive.lock", "candidate.json"}
                    and not os.path.lexists(rawdir), "select unused distinct receiving directories")
        publish(intent, dict(**tag, expanded_directory=str(rawdir)))
        publish(store / "candidate.json", decl.read_bytes())
        rawdir.mkdir(mode=0o700, exist_ok=True)
        private_dir(rawdir)
        sync_dir(parent)
        publish(rawdir / "owner.json", dict(store=str(store), **tag))
        packed, raw = store / "candidate.db.gz", rawdir / "database"
        ptmp, rtmp = store / "candidate.db.gz.partial", rawdir / "database.partial"
        receipt = store / "received.json"
        if expanded_only:
            require(not os.path.lexists(packed) and not os.path.lexists(ptmp),
                    "unexpected package for expanded-only job")
        result = dict(kind="dual-upgrade-received-v1", **tag, raw_sha256=c["raw_sha256"],
                      gzip_sha256=c["gzip_sha256"])
        if receipt.exists():
            if not expanded_only:
                result["state"] = identity(packed)
            result["expanded"] = dict(path=str(raw), state=identity(raw))
            require(load(receipt) == result, "received files changed")
            return

        for p in ((rtmp,) if expanded_only else (ptmp, rtmp)):
            if p.exists():
                identity(p)
                p.unlink()
                sync_dir(p.parent)
        gzip_need = 0 if expanded_only or packed.exists() else c["gzip_bytes"]
        raw_need = 0 if raw.exists() else c["raw_bytes"]
        same = store.stat().st_dev == parent.stat().st_dev
        require(shutil.disk_usage(store).free >= reserve + gzip_need + (raw_need if same else 0)
                and shutil.disk_usage(parent).free >= reserve + raw_need,
                "insufficient space for received and expanded target")

        if expanded_only:
            # No local gzip to recheck after a crash. Publish proof of the
            # verified stream before the raw rename. A partial must restart.
            verified = rawdir / "stream.json"
            if not raw.exists():
                with rtmp.open("xb") as ro:
                    scan(incoming, c, raw_out=ReceiveSink(ro, reserve))
                    durable(ro)
                publish(verified, result)
            require(load(verified) == result, "missing verified input stream")
        elif not packed.exists():
            require(not raw.exists(), "unexpected expanded target")
            with ptmp.open("xb") as po, rtmp.open("xb") as ro:
                scan(incoming, c, raw_out=ReceiveSink(ro, reserve), packed_out=ReceiveSink(po, reserve))
                durable(po)
                durable(ro)
            os.rename(ptmp, packed)
            sync_dir(store)
        elif not raw.exists():
            with packed.open("rb") as src, rtmp.open("xb") as ro:
                scan(src, c, raw_out=ReceiveSink(ro, reserve))
                durable(ro)
        if not raw.exists():
            os.rename(rtmp, raw)
        sync_dir(rawdir)
        if not expanded_only:
            result["state"] = readback(packed, c["gzip_bytes"], c["gzip_sha256"])
        result["expanded"] = dict(path=str(raw), state=readback(raw, c["raw_bytes"], c["raw_sha256"]))
        require(min(shutil.disk_usage(store).free, shutil.disk_usage(parent).free) >= reserve,
                "receiving reserve reached")
        publish(receipt, result)
