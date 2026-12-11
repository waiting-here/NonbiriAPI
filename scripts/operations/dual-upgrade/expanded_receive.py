"""Receive the sealed gzip and stage its unstarted database in one pass."""
import os
import shutil

from candidate import scan
from common import digest, identity, load, lock, private_dir, publish, require, sync_dir


def receive_expanded(store, decl, csha, incoming, parent, reserve):
    store,parent=private_dir(store),private_dir(parent)
    require(digest(decl)==csha and reserve>=0 and parent!=store,"candidate or staging parameters differ")
    c=load(decl)
    require(c["kind"]=="dual-upgrade-candidate-v1" and c["service_started"] is False,"invalid candidate")
    tag=dict(binding=c["binding"],candidate_sha256=csha)
    with lock(store,"receive"),lock(parent,"expanded-receive"):
        rawdir=parent/("expanded-"+csha)
        intent=store/"receive-intent.json"
        if not intent.exists():
            require({p.name for p in store.iterdir()}<={"receive.lock","candidate.json"} and not rawdir.exists(),
                    "select unused distinct receiving directories")
        publish(intent,dict(**tag,expanded_directory=str(rawdir)))
        publish(store/"candidate.json",decl.read_bytes())
        rawdir.mkdir(mode=0o700,exist_ok=True)
        private_dir(rawdir)
        sync_dir(parent)
        publish(rawdir/"owner.json",dict(store=str(store),**tag))
        packed=store/"candidate.db.gz"
        raw=rawdir/"database"
        if (store/"received.json").exists():
            r=load(store/"received.json")
            require(r["expanded"]==dict(path=str(raw),state=identity(raw)) and r["state"]==identity(packed)
                    and r["candidate_sha256"]==csha,"received files changed")
            return
        ptmp,rtmp=store/"candidate.db.gz.partial",rawdir/"database.partial"
        for p in (ptmp,rtmp):
            if p.exists():
                identity(p)
                p.unlink()
                sync_dir(p.parent)
        gzip_need=0 if packed.exists() else c["gzip_bytes"]
        raw_need=0 if raw.exists() else c["raw_bytes"]
        same=store.stat().st_dev==parent.stat().st_dev
        require(shutil.disk_usage(store).free>=reserve+gzip_need+(raw_need if same else 0)
                and shutil.disk_usage(parent).free>=reserve+raw_need,"insufficient space for received and expanded target")
        def sync(f):
            f.flush()
            os.fchmod(f.fileno(),0o400)
            os.fsync(f.fileno())
        class Sink:
            def __init__(self,f):
                self.f=f
            def write(self,data):
                require(shutil.disk_usage(self.f.name).free>=reserve+len(data),"receiving reserve reached")
                require(self.f.write(data)==len(data),"short receive write")
        if not packed.exists():
            require(not raw.exists(),"unexpected expanded target")
            with ptmp.open("xb") as po,rtmp.open("xb") as ro:
                scan(incoming,c,raw_out=Sink(ro),packed_out=Sink(po))
                sync(po)
                sync(ro)
            os.rename(ptmp,packed)
            sync_dir(store)
        elif not raw.exists():
            with packed.open("rb") as src,rtmp.open("xb") as ro:
                scan(src,c,raw_out=Sink(ro))
                sync(ro)
        if not raw.exists(): os.rename(rtmp,raw)
        sync_dir(rawdir)
        require(digest(packed)==c["gzip_sha256"] and digest(raw)==c["raw_sha256"],
                "received file differs from sealed bytes")
        publish(store/"received.json",dict(kind="dual-upgrade-received-v1",**tag,state=identity(packed),
                expanded=dict(path=str(raw),state=identity(raw)),raw_sha256=c["raw_sha256"],gzip_sha256=c["gzip_sha256"]))
