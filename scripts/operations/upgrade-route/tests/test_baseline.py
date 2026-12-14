"""Exercise genuine 63→64 custody, pre-expanded receipt/installation and after-open seed rotation."""
import argparse
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent))


class Trial:
    def __init__(self,unit,site,port,registry,previous):
        self.unit,self.site,self.port,self.registry,self.previous=unit,site,port,registry,previous

    def exercise(self,a,r,snap,local,store,job):
        import compressed_snapshot as core
        from host_fixture_helpers import setup_controller
        from host_gate import STATE_FIELDS,controller,update_controller
        from local_service import run
        from test_host import proc
        import direct_cli as cli
        ops=r/"operation";ops.mkdir()
        link=r/"current";link.symlink_to(r/"release")
        state=ops/"state.sh";lk=ops/"deployment.lock";lk.touch()
        parent=r/"staging";parent.mkdir()
        kit,inherited=setup_controller(ops,a.kit,lk,state,link)
        gate=["/bin/bash",kit/"host_phase.sh"]
        after=["/bin/bash",kit/"after_open.sh"]
        new=r/"new";new.mkdir()
        shutil.copyfile(a.server,new/"nonbiriapi");(new/"nonbiriapi").chmod(0o755)
        b=core.load(job/"candidate.json")["binding"];ctx=core.load(snap/"context.json")
        vals=dict.fromkeys(STATE_FIELDS,"0")
        vals.update(BACKUP_PATH=snap,SNAPSHOT_ID=snap.name,SNAPSHOT_BOOT_ID=Path("/proc/sys/kernel/random/boot_id").read_text().strip(),
            SNAPSHOT_SHA=b["context_sha256"],ARCHIVE_SHA=b["archive_sha256"],BACKUP_READY=1,CUTOVER_STARTED=1,PUBLIC_GATE_CLOSED=1,
            DB_DIR_LOCKED=1,MANUAL_PHASE="snapshotted",SOURCE_COMMIT=b["source"],TARGET_COMMIT=b["target"],PREV_TARGET=r/"release",
            NEW_RELEASE=new,DB_PATH=r/"database/nonbiriapi.db",UNIT_PATH=self.unit,USER_AUTHORITY=f"127.0.0.1:{self.port}",
            ADMIN_AUTHORITY=f"127.0.0.2:{self.port}",PROXY_STATE=ops,PROXY_TOKEN="v152-fixture",RESERVE_BYTES=1<<30,
            ARTIFACT_SHA256=b["server_sha256"],CONVERTER_UNIT="",REHEARSE_UNIT="")
        state.write_text("".join(f'declare -g -- {k}="{v}"\n' for k,v in vals.items()))
        core.save(ops/"state.json",dict(phase="closed",token="v152-fixture"))
        core.save(ops/"host.json",dict(dual=str(a.dual),receiver=str(store),stage_parent=str(parent)))
        (snap/"deployment.phase").write_text("backup_ready\n")
        for n in ("apply-stdout.json","authorization.json"):shutil.copyfile(job/n,store/n)
        receipt = core.load(store / "received.json")
        expanded = receipt["expanded"]
        raw_only = receipt.get("storage") == "expanded-only"
        assert raw_only == (self.previous != "none")
        assert (store / "candidate.db.gz").exists() != raw_only
        raw=Path(expanded["path"])
        db=vals["DB_PATH"]
        old_inode=db.stat().st_ino
        auth=core.digest(job/"authorization.json")
        if raw_only:
            proc([*gate, "register", "--strategy", "release", "--job", b["job"],
                  "--authorization-sha", auth], success=False)
            assert db.stat().st_ino == old_inode and raw.exists()
        reg=json.loads(proc([*gate,"register","--strategy","keep","--job",b["job"],"--authorization-sha",auth]).stdout)["registration_sha256"]
        flags=["--registration-sha",reg]
        proc([*after,*flags],success=False)
        proc([*gate,"release",*flags])
        held=parent/("v152-host-"+snap.name)/"original/nonbiriapi.db"
        assert held.stat().st_ino==old_inode
        inject="""import os,sys,pathlib,runpy
f=sys.argv.pop(1);sys.path.insert(0,str(pathlib.Path(f).parent));rename=os.rename
def crash(a,b):
 rename(a,b)
 if pathlib.Path(b).name=='candidate.part':os._exit(71)
os.rename=crash
runpy.run_path(f,run_name='__main__')"""
        rc=proc([*inherited,sys.executable,"-B","-c",inject,kit/"host_install.py","install",*flags],success=False).returncode
        assert rc==71 and not raw.exists() and not db.exists()
        proc([*gate,"install",*flags])
        assert db.stat().st_ino==expanded["state"][1] and core.digest(db)==core.load(job/"candidate.json")["raw_sha256"]
        link.unlink();link.symlink_to(new)
        probes=run(link/"nonbiriapi",db,r/"config/master.key")
        cli.boundary(snap,"open_intent")
        update_controller(state,dict(OPEN_INTENT="1",PUBLIC_OPENED="1",PUBLIC_GATE_CLOSED="0",DEPLOYMENT_COMMITTED="1",
                                    SYMLINK_SWITCHED="1",NEW_SERVICE_STARTED="1",MANUAL_PHASE="complete"))
        (snap/"deployment.phase").write_text("complete\n")
        cli.terminal(snap,b["source"],b["target"],b["context_sha256"],b["archive_sha256"])
        expected=proc([*after,*flags]).stdout.decode().strip()
        assert expected==core.digest(snap/"v152-host/opened-selection.json")
        base=[sys.executable,"-B",a.dual.parent/"upgrade-route/baseline.py"]
        args=["prepare",self.registry,"--selection",snap/"v152-host/opened-selection.json","--selection-sha",expected,
            "--authorization",job/"authorization.json","--candidate",job/"candidate.json","--packed",job/"candidate.db.gz",
            "--scope","local-candidate","--target",b["target"],"--expected",self.previous]
        wrong_root=args.copy()
        wrong_root[1]=local
        original_names={p.name for p in local.iterdir()}
        proc([*base,*wrong_root],success=False)
        assert {p.name for p in local.iterdir()}==original_names
        bad=args.copy();bad[bad.index("--target")+1]=b["source"]
        proc([*base,*bad],success=False)
        proc([*base,*args,"--reserve-bytes",str(1<<62)],success=False)
        # An interrupted build may leave an unaccepted partial. A verified predecessor is still usable.
        assert json.loads(proc([*base,"status",self.registry]).stdout)["active"]==(None if self.previous=="none" else self.previous)
        corrupt=r/"corrupt.gz"
        data=(job/"candidate.db.gz").read_bytes();corrupt.write_bytes(data[:-10])
        bad=args.copy();bad[bad.index("--packed")+1]=corrupt
        proc([*base,*bad],success=False)

        # Kill after durable seed acceptance but before switching the registry.
        fault="""import sys,pathlib,runpy,os
f=sys.argv.pop(1);sys.path[:0]=[str(pathlib.Path(f).parent.parent/'dual-upgrade')]
import common
put=common.publish
def crash(path,data):
 put(path,data)
 if path.name=='accepted.json':os._exit(79)
common.publish=crash
runpy.run_path(f,run_name='__main__')"""
        assert proc([sys.executable,"-B","-c",fault,base[-1],*args],success=False).returncode==79
        state_a=json.loads(proc([*base,"status",self.registry]).stdout)
        assert state_a["pending"]==expected and state_a["active"]==(None if self.previous=="none" else self.previous)
        accepted=json.loads(proc([*base,*args]).stdout)
        assert json.loads(proc([*base,*args]).stdout)==accepted
        seed=self.registry/("baseline-"+expected)
        assert [p for p in self.registry.iterdir() if p.is_dir()]==[seed]
        manifest=core.load(seed/"seed.json")
        assert manifest["sha256"]==core.digest(seed/"database")==core.load(job/"candidate.json")["raw_sha256"]
        assert core.digest(seed/"blocks")==manifest["catalog_sha256"] and (local/"source.tar.gz").exists()
        proc([*base,"use","--expected",expected,self.registry,"--","/usr/bin/test","-s","{seed}"],success=True)
        self.result=dict(selection=expected,prior=self.previous,apply=b["target_version"],expanded_bytes=db.stat().st_size,
                         retained_source_inode=True,installed_received_inode=True,gzip_bytes=accepted["gzip_bytes"],
                         expanded_only=raw_only,
                         raw_bytes=accepted["raw_bytes"],seed_accepted=True,interruption_exit=[rc,79],
                         boot=probes,original_recovery_sha256=core.digest(local/"source.local-custody.json"))


def main(a):
    sys.path[:0]=[str(a.dual),str(a.legacy)]
    import test_kit
    from test_host import proxy,stopped_unit,proc
    from extend_host import extend
    import json
    os.umask(0o077)
    with tempfile.TemporaryDirectory(dir="/var/tmp") as td,stopped_unit() as unit,proxy(Path(td)) as (site,port):
        root=Path(td);a.kit=root/"bound-kit";extend(a.base,a.kit)
        sys.path.insert(0,str(a.kit))
        registry=root/"baselines";registry.mkdir()
        old="none";results=[]
        original=test_kit.run
        for n in ("first","replacement"):
            r=root/n;r.mkdir()
            t=Trial(unit,site,port,registry,old)
            expanded=r/"receiver-volume";expanded.mkdir()
            def capture(cmd,*args,**kw):
                if args and args[0]=="receive":
                    flags = ["--expand-in", expanded]
                    if n == "replacement":
                        flags.append("--expanded-only")
                    fault=[*cmd,*args,*flags]
                    # A failed low-space receive keeps the source and its existing backups for retry.
                    with open(os.devnull,"rb") as empty:
                        p=subprocess.run([*fault,"--reserve-bytes",str(1<<62)],stdin=empty,capture_output=True)
                    assert p.returncode!=0 and b"insufficient space" in p.stderr
                    return original(cmd,*args,*flags,**kw)
                if n == "replacement" and args and args[0] == "admit":
                    if kw.get("success", True):
                        original(cmd, *args, success=False)
                    receipt = json.loads((args[1] / "received.json").read_text())
                    return original(cmd, *args, "--keep-expanded", receipt["expanded"]["path"], **kw)
                return original(cmd,*args,**kw)
            test_kit.run=capture
            test_kit.main(a,r,t)
            results.append(t.result)
            old=t.result["selection"]
        assert all((root/n/"local/genuine-v151/source.tar.gz").exists() for n in ("first","replacement"))
        cli=[sys.executable,"-B",a.dual.parent/"upgrade-route/baseline.py"]
        proc([*cli,"retire",registry,"--expected",results[0]["selection"]],success=False)
        proc([*cli,"retire",registry,"--expected",old])
        assert not [f for f in registry.iterdir() if f.is_dir()]
        assert all((root/n/"local/genuine-v151/source.tar.gz").exists() for n in ("first","replacement"))
        print(json.dumps(dict(verified=results,two_independent_recovery_archives_preserved=True),sort_keys=True))

if __name__=="__main__":
    p=argparse.ArgumentParser()
    for v in ("legacy","base","dual","server","old","old-info","converter"):p.add_argument("--"+v,type=Path,required=True)
    main(p.parse_args())
