"""Isolated real ELF, SQLite/WAL, source custody, selected release, and two station exercise."""
import argparse
import contextlib
import json
import os
from pathlib import Path
import shlex
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

HERE=Path(__file__).resolve().parent


def exercise(args,r,unit,gate,port):
    from host_gate import STATE_FIELDS,controller,update_controller
    from host_fixture_helpers import setup_controller
    from test_host import proc
    import compressed_snapshot as core
    import release_identity as rel
    from local_service import run
    dirs=[r/n for n in ("db","release","new","ops","config","snapshots","backups")]
    for d in dirs: d.mkdir()
    dbdir,old,new,ops,cfg,snaps,backups=dirs
    db=dbdir/"nonbiriapi.db"
    key=cfg/"master.key";key.write_bytes(os.urandom(32))
    env=cfg/"admin.env";env.write_text("NONBIRI_ADMIN_USERNAME=rehearsal\n")
    source,target=rel.SOURCE["commit"],rel.TARGET["commit"]
    shutil.copyfile(args.old,old/"nonbiriapi");(old/"nonbiriapi").chmod(0o755)
    shutil.copyfile(args.new,new/"nonbiriapi");(new/"nonbiriapi").chmod(0o755)
    (old/"build-info.txt").write_bytes(subprocess.check_output(["go","version","-m",old/"nonbiriapi"]))
    (old/"release.env").write_text(f"source_commit={source}\nbinary_sha256={core.digest(old/'nonbiriapi')}\n")
    (old/"SHA256SUMS").write_text("".join(core.digest(old/n)+"  "+n+"\n" for n in ("nonbiriapi","release.env","build-info.txt")))
    link=r/"current";link.symlink_to(old,target_is_directory=True)
    state=ops/"state.sh";lk=ops/"deployment.lock";lk.touch()
    installed,inherited=setup_controller(ops,args.kit,lk,state,link)
    hooks(ops)
    cli=[sys.executable,"-B",installed/"direct_cli.py"]
    bridge=["/bin/bash",installed/"patch_phase.sh"]
    review=rel.IDENTITY["review_sha256"]
    bootstrap=run(old/"nonbiriapi",db,key)
    import secrets,hashlib
    caller="nbk_"+secrets.token_urlsafe(32)
    (cfg/"fixture-caller").write_text(caller)
    now=int(time.time())
    with contextlib.closing(sqlite3.connect(db)) as c:
        eid="op_"+"A"*22
        c.execute("insert into maintenance_events(id,action,created_at,resolved_at,deidentify_at,retain_until) values(?,'disable',?,?,?,?)",(eid,now,now,now+7776000,now+34560000))
        c.execute("update maintenance_state set enabled=0,revision=2,changed_at=?,current_event_id=? where id=1",(now,eid))
        c.execute("update site_config set value='0' where key='maintenance_mode'")
        zero=bytes(16)
        uid=c.execute("insert into users(discord_id,username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?,?,?)",("local-probe","probe",*([zero]*8),now,now)).lastrowid
        c.execute("insert into caller_keys(user_id,generation,key_hash,display_head,display_tail,key_created_at,updated_at) values(?,1,?,?,?,?,?)",(uid,hashlib.sha256(caller.encode()).digest(),caller[4:8],caller[-4:],now,now))
        c.commit()
    results=[]
    for branch in ("revert","activate"):
        started=time.monotonic()
        snap=snaps/branch;snap.mkdir()
        # A committed transaction remains solely in WAL; use a real application table.
        stmt="import os,sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute('pragma journal_mode=WAL');c.execute('pragma user_version=2');c.commit();os._exit(0)"
        proc([sys.executable,"-c",stmt,db])
        wal=Path(str(db)+"-wal").stat().st_size
        assert wal>32
        sealargs=[snap,dbdir,env,key,unit,old,target,installed/"source-schema.json",installed/"target-schema.json"]
        if branch=="revert":
            with contextlib.closing(sqlite3.connect(db)) as c:
                c.execute("update schema_state set version=63");c.commit()
            proc([*cli,"seal",*sealargs],success=False)
            assert not (snap/"source.sealed.json").exists()
            with contextlib.closing(sqlite3.connect(db)) as c:
                c.execute("update schema_state set version=64");c.commit()
            with contextlib.closing(sqlite3.connect(db)) as c:
                c.execute("create table unknown_patch_schema(id)");c.commit()
            proc([*cli,"seal",*sealargs],success=False)
            assert not (snap/"source.sealed.json").exists()
            with contextlib.closing(sqlite3.connect(db)) as c:
                c.execute("drop table unknown_patch_schema");c.commit()
            proc([sys.executable,"-c",stmt,db])
        values=dict.fromkeys(STATE_FIELDS,"0")
        values.update(BACKUP_PATH=snap,SNAPSHOT_ID=branch,SNAPSHOT_BOOT_ID=Path("/proc/sys/kernel/random/boot_id").read_text().strip(),
            SNAPSHOT_SHA="",ARCHIVE_SHA="",BACKUP_READY=0,CUTOVER_STARTED=0,PUBLIC_GATE_CLOSED=0,
            DB_DIR_LOCKED=0,MANUAL_PHASE="prepared",SOURCE_COMMIT=source,TARGET_COMMIT=target,PREV_TARGET=old,NEW_RELEASE=new,
            DB_PATH=db,UNIT_PATH=unit,USER_AUTHORITY=f"127.0.0.1:{port}",ADMIN_AUTHORITY=f"127.0.0.2:{port}",
            PROXY_STATE=ops,PROXY_TOKEN="v152-fixture",RESERVE_BYTES=1<<30,ARTIFACT_SHA256=rel.IDENTITY["server_sha256"],
            CONVERTER_UNIT="",REHEARSE_UNIT="")
        state.write_text("".join(f'declare -g -- {k}="{v}"\n' for k,v in values.items()))
        marker=ops/"state.json"
        core.save(marker,dict(phase="closed",token="v152-fixture"),replace=marker.exists())
        gate.closed=True
        opts=["--scope","rehearsal","--review-sha",review]
        proc([*bridge,"snapshot",*opts])
        ctx=core.digest(snap/"context.json")
        assert controller(state)["MANUAL_PHASE"]=="source_sealed"
        local=backups/snap.name
        proc([sys.executable,"-B",installed/"receive_full.py","--snapshot",snap,"--directory",local,
              "--reserve-bytes",str(1<<30),"--context-sha256",ctx,"--",*cli])
        ack=local/"source.local-custody.json"
        flags=["--scope","rehearsal","--review-sha",review,"--context-sha",ctx]
        proc([*bridge,"accept",*flags,"--receipt",ack,"--receipt-sha","0"*64],success=False)
        assert controller(state)["BACKUP_READY"]=="0"
        proc([*bridge,"accept",*flags,"--receipt",ack,"--receipt-sha",core.digest(ack)])
        proc([*bridge,"accept",*flags,"--receipt",ack,"--receipt-sha",core.digest(ack)])
        assert controller(state)["BACKUP_READY"]=="1"
        sealed=time.monotonic()
        original=core.regular(db)
        wrong=flags.copy();wrong[-1]="0"*64
        proc([*bridge,"select",*wrong],success=False)
        assert link.resolve()==old and core.regular(db)==original
        proc([*bridge,"select",*flags[:1],"release",*flags[2:]],success=False)
        # Anchor the real deployment lock and kill after atomic link publication, before durable phase update.
        inject="""import os,sys,pathlib,runpy
f=sys.argv.pop(1);sys.path.insert(0,str(pathlib.Path(f).parent));fn=os.replace
def crash(a,b):
 fn(a,b)
 if pathlib.Path(b).name=='current':os._exit(72)
os.replace=crash
runpy.run_path(f,run_name='__main__')"""
        assert proc([*inherited,sys.executable,"-B","-c",inject,installed/"patch_host.py","select",*flags],success=False).returncode==72
        assert link.resolve()==new and controller(state)["MANUAL_PHASE"]=="snapshotted"
        proc([*bridge,"select",*flags])
        assert core.regular(db)==original and controller(state)["MANUAL_PHASE"]=="patch_selected"

        cutover=time.monotonic()
        if branch=="revert":
            proc([*bridge,"revert",*flags])
            proc([*bridge,"select",*flags],success=False)
            assert link.resolve()==old and core.regular(db)==original
            probes=run(link/"nonbiriapi",db,key)
        else:
            proc([*bridge,"activate",*flags])
            assert controller(state)["MANUAL_PHASE"]=="complete" and (snap/"terminal.json").exists()
            probes=json.loads((ops/"actual-probes.json").read_bytes())
            with contextlib.closing(sqlite3.connect(db)) as c:
                c.execute("create table after_public (v integer)");c.execute("insert into after_public values (37)");c.commit()
            after=core.regular(db)
            for cmd in ("select","revert","activate"):
                proc([*bridge,cmd,*flags],success=False)
            assert core.regular(db)==after and link.resolve()==new
            with contextlib.closing(sqlite3.connect(db)) as c: assert c.execute("select v from after_public").fetchone()==(37,)
        results.append(dict(branch=branch,wal_bytes=wal,source_custody_seconds=round(sealed-started,3),
            selection_including_negative_and_interruption_seconds=round(cutover-sealed,3),
            startup_and_validation_seconds=round(time.monotonic()-cutover,3),**probes))
    return dict(bootstrap=bootstrap,results=results,scope="rehearsal-private-network")


def hooks(ops):
    # Version shell test adapter: real underlying release selection, DB and requests; no external hosts.
    # An installed release controller supplies its normal health/publication methods in deployment.
    names=" ".join(__import__("host_gate").STATE_FIELDS)
    hooksfile=ops/"common.sh"
    helpers=r'''
manual_init(){ [[ "$1" == status ]]; exec 9>>"$LOCK_FILE"; flock -n 9; source "$STATE"; }
verify_preflight_source_identity_unchanged(){ test -f "$PREV_TARGET/nonbiriapi"; }
close_public_admission(){ PUBLIC_GATE_CLOSED=1; }
stop_and_seal_source(){
  CUTOVER_STARTED=1 DB_DIR_LOCKED=1
  write_deployment_phase stopping_service
  compressed seal "$BACKUP_PATH" "$(dirname "$DB_PATH")" "$(dirname "$MANUAL_ROOT")/config/admin.env" "$(dirname "$MANUAL_ROOT")/config/master.key" "$UNIT_PATH" "$PREV_TARGET" "$TARGET_COMMIT" "$SOURCE_SCHEMA_INFO" "$TARGET_SCHEMA_INFO"
}
confirm_target_still_pinned(){ [[ -f "$NEW_RELEASE/nonbiriapi" ]]; }
verify_pinned_target(){ [[ "$(sha256sum "$NEW_RELEASE/nonbiriapi" | cut -d' ' -f1)" == "$ARTIFACT_SHA256" ]]; }
save_state(){
  declare -p FIELD_NAMES | sed 's/^declare --/declare -g --/' > "$STATE.fixture"
  mv "$STATE.fixture" "$STATE"
}
preserve_exit(){ return 0; }
policy_once(){ :; }
activate_release(){
  python3 -B PROBE "$CURRENT_LINK/nonbiriapi" "$DB_PATH" "$MANUAL_ROOT/../config/master.key" > "$MANUAL_ROOT/actual-probes.json"
  NEW_SERVICE_STARTED=1 DEPLOYMENT_COMMITTED=1
}
check_local_readiness(){ test -s "$MANUAL_ROOT/actual-probes.json"; }
open_public_admission(){ PUBLIC_OPENED=1 PUBLIC_GATE_CLOSED=0; }
check_public_health(){ :; }
check_public_readiness(){ :; }
observe_opened_service(){ :; }
policy_restore(){ :; }
write_deployment_phase(){ printf '%s\n' "$1" > "$BACKUP_PATH/deployment.phase"; }
finish_public_admission(){ :; }
SITE_ORIGIN=https://127.0.0.1
'''.replace("FIELD_NAMES",names).replace("PROBE",shlex.quote(str(HERE/"local_service.py")))
    with hooksfile.open("a") as f: f.write(helpers)


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for n in ("kit","legacy","old","new"):p.add_argument("--"+n,type=Path,required=True)
    a=p.parse_args()
    sys.path[:0]=[str(a.kit),str(a.legacy)]
    from test_host import stopped_unit,proxy
    os.umask(0o077)
    with tempfile.TemporaryDirectory(dir="/var/tmp") as d,stopped_unit() as unit,proxy(Path(d)) as (gate,port):
        print(json.dumps(exercise(a,Path(d),unit,gate,port),sort_keys=True))
