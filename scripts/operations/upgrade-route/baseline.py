#!/usr/bin/env python3
"""Keep one verified next-upgrade seed on a dedicated private Linux volume after opening."""
import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

HERE=Path(__file__).resolve().parent
sys.path[:0]=[str(HERE.parent/"dual-upgrade"),str(HERE.parent/"seed-backup")]
import seed
from candidate import scan
from common import digest, encoded, identity, load, publish, require, sync_dir

NAMES={"database","blocks","seed.json","accepted.json"}
STATE="registry.json"


@contextlib.contextmanager
def registry_lock(root):
    fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY)
    try:
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        yield fd
    finally:
        os.close(fd)


def save(root,state):
    with tempfile.NamedTemporaryFile(dir=root,prefix=".registry-",delete=False) as f:
        tmp=Path(f.name)
        try:
            f.write(encoded(state))
            seed.flush_file(f)
            os.replace(tmp,root/STATE)
            sync_dir(root)
        finally:
            tmp.unlink(missing_ok=True)


def selection(a):
    for path in (a.selection,a.authorization,a.candidate,a.packed):
        identity(path)
    require(digest(a.selection)==a.selection_sha,"selected deployment differs from authenticated host handoff")
    s=load(a.selection)
    c=load(a.candidate)
    auth=load(a.authorization)
    b=c["binding"]
    require(s["kind"]=="opened-dual-candidate-v1" and s["scope"]==a.scope and
            s["target"]==a.target and all(s[k]==b[k] for k in
               ("job","source","target","snapshot","context_sha256","archive_sha256","server_sha256","custody_sha256"))
            and s["authorization_sha256"]==digest(a.authorization) and s["raw_sha256"]==c["raw_sha256"] and
            auth["kind"]=="dual-upgrade-install-authorization-v1" and auth["binding"]==b and
            s["candidate_sha256"]==auth["candidate_sha256"]==digest(a.candidate) and
            auth["converter_stdout_sha256"]==c["converter_stdout_sha256"] and
            c["kind"]=="dual-upgrade-candidate-v1" and c["service_started"] is False,
            "opened host, authorization and unstarted candidate differ")
    return s,c


def folder(root,ident):
    require(re.fullmatch("[0-9a-f]{64}",ident),"invalid selection digest")
    return root/("baseline-"+ident)


def erase(root,ident):
    p=folder(root,ident)
    if p.exists():
        seed.private_dir(p)
        require({f.name for f in p.iterdir()}<=NAMES,"unknown files in owned baseline slot")
        for f in p.iterdir():
            identity(f)
            f.unlink()
        sync_dir(p)
        p.rmdir()
    sync_dir(root)


def finish_gc(root,st):
    if st["retiring"]:
        require(st["retiring"]!=st["active"],"invalid retirement")
        erase(root,st["retiring"])
        st["retiring"]=None
        save(root,st)


class Catalog:
    def __init__(self,db,index,root,reserve):
        self.db,self.index,self.root,self.reserve=db,index,root,reserve
        self.pending=bytearray()
        self.hash=hashlib.sha256()

    def block(self,data):
        h=hashlib.sha256(data).digest()
        self.index.write(h)
        self.hash.update(h)

    def write(self,data):
        require(shutil.disk_usage(self.root).free>=len(data)+self.reserve+4096,"baseline reserve reached")
        self.db.write(data)
        self.pending.extend(data)
        while len(self.pending)>=seed.BLOCK:
            self.block(self.pending[:seed.BLOCK])
            del self.pending[:seed.BLOCK]

    def finish(self):
        if self.pending: self.block(self.pending)
        seed.flush_file(self.db)
        seed.flush_file(self.index)


def checked(p):
    a=load(p/"accepted.json")
    require(p.name=="baseline-"+a["selection_sha256"] and
            all(identity(p/n)==sig for n,sig in a["files"].items()) and
            set(a["files"])=={"database","blocks","seed.json"},"accepted seed changed")
    return a


def prepare(a,root,st):
    s,c=selection(a)
    target=a.selection_sha
    p=folder(root,target)
    if st["active"]==target:
        return checked(p)
    require((st["active"] or "none")==a.expected,"stale previous selection")
    require(st["pending"] in (None,target),"a different replacement is unfinished")
    if not st["pending"]:
        require(not os.path.lexists(p),"unregistered destination exists")
        st["pending"]=target
        save(root,st)
    if not (p/"accepted.json").exists():
        erase(root,target)
        need=c["raw_bytes"]+32*((c["raw_bytes"]+seed.BLOCK-1)//seed.BLOCK)+8192
        require(a.reserve_bytes>=0 and shutil.disk_usage(root).free>=need+a.reserve_bytes,
                "insufficient space to retain the accepted baseline while building its successor")
        p.mkdir(mode=0o700)
        sync_dir(root)
        before=identity(a.packed)
        with (p/"database").open("xb") as db,(p/"blocks").open("xb") as blocks,a.packed.open("rb") as src:
            dst=Catalog(db,blocks,p,a.reserve_bytes)
            scan(src,c,raw_out=dst)
            dst.finish()
        require(before==identity(a.packed) and digest(p/"database")==c["raw_sha256"] and
                digest(p/"blocks")==dst.hash.hexdigest(),"on-disk seed or source changed")
        publish(p/"seed.json",dict(protocol=seed.PROTOCOL,size=c["raw_bytes"],sha256=c["raw_sha256"],
                                  catalog_sha256=dst.hash.hexdigest()))
        for n in ("database","blocks","seed.json"):
            (p/n).chmod(0o400)
            with (p/n).open("rb") as f: os.fsync(f.fileno())
        publish(p/"accepted.json",dict(kind="opened-candidate-seed-v1",selection_sha256=target,opened=s,
                raw_sha256=c["raw_sha256"],raw_bytes=c["raw_bytes"],gzip_sha256=c["gzip_sha256"],
                gzip_bytes=c["gzip_bytes"],files={n:identity(p/n) for n in ("database","blocks","seed.json")}))
    proof=checked(p)
    require(proof["opened"]==s,"pending seed from a different deployment")
    st.update(active=target,pending=None,retiring=st["active"])
    save(root,st)
    finish_gc(root,st)
    return proof


def main():
    os.umask(0o077)
    p=argparse.ArgumentParser(description=__doc__)
    subs=p.add_subparsers(dest="action",required=True)
    for name in ("prepare","retire","cancel","use","status"):
        c=subs.add_parser(name)
        c.add_argument("root",type=Path)
        if name!="status": c.add_argument("--expected",required=True)
        if name=="prepare":
            for n in ("selection","authorization","candidate","packed"): c.add_argument("--"+n,type=Path,required=True)
            for n in ("selection-sha","scope","target"): c.add_argument("--"+n,required=True)
            c.add_argument("--reserve-bytes",type=int,default=1<<30)
        if name=="use": c.add_argument("command",nargs=argparse.REMAINDER)
    a=p.parse_args()
    root=seed.private_dir(a.root)
    with registry_lock(root) as fd:
        if not (root/STATE).exists():
            require(a.action=="prepare" and all(f.name.startswith(".registry-") and identity(f) for f in root.iterdir()),
                    "select a new empty owner-only baseline registry")
            save(root,dict(kind="next-upgrade-baseline-registry-v1",active=None,pending=None,retiring=None))
        st=load(root/STATE)
        require(st["kind"]=="next-upgrade-baseline-registry-v1","not a baseline registry")
        finish_gc(root,st)
        if a.action=="prepare":
            result=prepare(a,root,st)
        elif a.action=="status":
            result=st
            if st["active"]: checked(folder(root,st["active"]))
        elif a.action=="use":
            require(a.expected==st["active"],"stale selected baseline")
            selected=folder(root,st["active"])
            checked(selected)
            cmd=a.command[1:] if a.command[:1]==["--"] else a.command
            require("{seed}" in cmd,"supply a command and the {seed} path argument")
            subprocess.run([str(selected) if arg=="{seed}" else arg for arg in cmd],pass_fds=(fd,),check=True)
            return
        else:
            field="active" if a.action=="retire" else "pending"
            require(a.expected==st[field] and (field!="active" or not st["pending"]),"stale retirement or unresolved replacement")
            st["retiring"]=st[field]
            st[field]=None
            save(root,st)
            finish_gc(root,st)
            result=st
        print(json.dumps(result,sort_keys=True))

if __name__=="__main__":
    try: main()
    except (KeyError,OSError,ValueError,RuntimeError,subprocess.SubprocessError) as e: sys.exit(str(e))
