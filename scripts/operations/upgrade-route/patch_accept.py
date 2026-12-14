"""Accept the verified final source and advance the existing closed deployment controller."""
import os
from pathlib import Path

import compressed_snapshot as core
import direct_source as direct
import host_gate
import release_identity as rel


def accept(a,root,state,anchor,s):
    snap=core.private_directory(s["BACKUP_PATH"])
    ctxdir,ctx,seal=direct.load_seal(core,snap)
    rel.check_context(ctx)
    paths=ctx["paths"]
    old=Path(s["PREV_TARGET"])
    req=core.require
    req(snap.name==s["SNAPSHOT_ID"] and s["MANUAL_PHASE"] in ("source_sealed","stream_finished","snapshotted")
        and ctx["source_commit"]==s["SOURCE_COMMIT"] and ctx["target_commit"]==s["TARGET_COMMIT"]
        and seal["context_sha256"]==a.context_sha and s["SNAPSHOT_SHA"] in ("",a.context_sha)
        and s["DB_STATE_CHANGED"]=="0" and s["SNAPSHOT_BOOT_ID"]==Path("/proc/sys/kernel/random/boot_id").read_text().strip(),
        "receipt does not match the current stopped snapshot")
    for k in ("CUTOVER_STARTED","PUBLIC_GATE_CLOSED","DB_DIR_LOCKED"):
        req(s[k]=="1","source fence incomplete")
    for k in ("OPEN_INTENT","PUBLIC_OPENED","DEPLOYMENT_COMMITTED","SYMLINK_SWITCHED","NEW_SERVICE_STARTED",
              "SOURCE_RESTORE_STARTED","FAILED","CONVERTER_OWNS_DATABASE"):
        req(s[k]=="0","controller has advanced")
    req(Path(paths["database"])/"nonbiriapi.db"==Path(s["DB_PATH"]) and paths["unit"]==s["UNIT_PATH"] and
        Path(anchor["current_link"]).is_symlink() and Path(anchor["current_link"]).resolve(strict=True)==old==Path(paths["release"]),
        "stopped paths disagree")
    req(all(not os.path.lexists(snap/n) for n in ("restore-forbidden.json","restore-stage.json","restore-extracted.json",
                                                  "restore.json","terminal.json")),"recovery or opening already selected")
    req((snap/"deployment.phase").read_text().strip() in ("stopping_service","backup_ready"),"snapshot phase differs")
    host_gate.unit_stopped(Path(paths["unit"]).name,Path(paths["unit"]))
    for k in ("REHEARSE_UNIT","CONVERTER_UNIT"):
        if s[k]:host_gate.unit_stopped(s[k])
    host_gate.closed_probes(s)
    core.private_file(a.receipt)
    direct.accept_uploaded(core,snap,a.receipt,a.receipt_sha)
    accepted=core.load(snap/"source.custody-accepted.json")
    fields=dict(BACKUP_READY="1",MANUAL_PHASE="snapshotted",SNAPSHOT_SHA=a.context_sha,ARCHIVE_SHA=accepted["archive_sha256"])
    req(s["ARCHIVE_SHA"] in ("",fields["ARCHIVE_SHA"]),"different archive already selected")
    host_gate.atomic_text(snap/"deployment.phase",b"backup_ready\n")
    host_gate.check_closed(anchor,{**s,**fields})
    host_gate.update_controller(state,fields)
    print(accepted["custody_sha256"])
