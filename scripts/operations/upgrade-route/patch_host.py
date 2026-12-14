"""Patch gate under the same deploy lock as the controller. See patch_phase.sh."""
import argparse
import json
import os
from pathlib import Path
import sys
import socket

import compressed_snapshot as core
import direct_source as direct
from host_gate import controller, deployed_lock, host_writer, update_controller
import host_gate
import release_identity as rel

ROOT=Path(__file__).resolve().parent.parent
req=core.require


def run(a):
    if a.scope=="rehearsal":
        req(os.stat("/proc/self/ns/net").st_ino!=os.stat("/proc/1/ns/net").st_ino and
            {n for _,n in socket.if_nameindex()}=={"lo"},"rehearsal selection needs isolated loopback")
    root=core.private_directory(ROOT)
    anchor=core.load(root/"host-controller.json")
    state=root/"state.sh"
    lock=Path(anchor["lock"])
    li=core.private_file(lock)
    req(anchor["state"]==str(state) and core.digest(root/"common.sh")==anchor["controller_sha256"] and
        (li["dev"],li["ino"])==(anchor["lock_dev"],anchor["lock_ino"]),"wrong controller binding")
    with deployed_lock(lock),host_writer(root):
        s=controller(state)
        req(rel.IDENTITY["scope"]==a.scope and rel.IDENTITY["review_sha256"]==a.review_sha
            and (a.action in ("preflight","accept") or s["SNAPSHOT_SHA"]==a.context_sha),"stale review, scope or snapshot")
        if a.action=="preflight":
            req(s["MANUAL_PHASE"]=="prepared" and s["FAILED"]=="0" and s["CUTOVER_STARTED"]=="0" and
                s["BACKUP_READY"]=="0" and s["OPEN_INTENT"]=="0" and s["DEPLOYMENT_COMMITTED"]=="0" and
                s["SOURCE_COMMIT"]==rel.SOURCE["commit"] and s["TARGET_COMMIT"]==rel.TARGET["commit"] and
                s["ARTIFACT_SHA256"]==rel.IDENTITY["server_sha256"] and
                Path(anchor["current_link"]).resolve(strict=True)==Path(s["PREV_TARGET"]),
                "selected deployment does not match approved preparation")
            return
        req(a.context_sha,"supply the expected stopped snapshot digest")
        if a.action=="accept":
            from patch_accept import accept
            req(a.receipt is not None and a.receipt_sha,"expected independently signed-off local custody receipt")
            accept(a,root,state,anchor,s)
            return
        current=Path(anchor["current_link"])
        old,new=Path(s["PREV_TARGET"]),Path(s["NEW_RELEASE"])
        loc=current.resolve(strict=True)
        req(current.is_symlink() and loc in (old,new) and old!=new,"unexpected current link")
        phase=s["MANUAL_PHASE"]
        req(phase in ("snapshotted","patch_selected"),"patch phase has advanced or recovered")
        # The shared closure gate always checks the actual source unit, backup, ELF and both public fences.
        # Before a selection intent only the old link is valid. A durable intent owns both possible link states.
        snap=core.private_directory(s["BACKUP_PATH"])
        intent=snap/"patch-selection.json"
        req(loc==old or intent.exists(),"target link lacks a selection record")
        _,ctx,seal,binary=host_gate.check_closed(dict(current_link=str(current)),s)
        direct.source_unchanged(core,ctx,seal)
        target_file=core.regular(binary)
        req(s["DB_STATE_CHANGED"]=="0" and (intent.exists() or core.digest(binary)==rel.IDENTITY["server_sha256"]),
            "original bytes or reviewed target changed")
        proof=dict(kind="original-database-patch-v1",review=a.review_sha,context=a.context_sha,scope=a.scope,
                   custody=core.digest(snap/"received-source.local-custody.json"),archive=s["ARCHIVE_SHA"],
                   source=ctx["source_commit"],target=ctx["target_commit"],target_file=target_file,target_sha256=rel.IDENTITY["server_sha256"])
        if intent.exists(): req(core.load(intent)==proof,"different patch selection already owns the link")
        if a.action=="select" and not intent.exists(): core.save(intent,proof)
        req(intent.exists(),"no current patch choice")
        cancel=snap/"patch-withdrawn.json"
        if a.action=="revert":
            if not cancel.exists(): core.save(cancel,proof)
            req(core.load(cancel)==proof,"different rollback intent")
        else:
            req(not cancel.exists(),"original release already selected for recovery")
        if a.action in ("select","revert"):
            selected=new if a.action=="select" else old
            tmp=current.parent/(".patch-link-"+a.context_sha)
            if loc!=selected:
                if os.path.lexists(tmp): req(tmp.is_symlink() and tmp.resolve()==selected,"unexpected partial link")
                else: tmp.symlink_to(selected,target_is_directory=True)
                os.replace(tmp,current)
            core.sync_dir(current.parent)
            update_controller(state,{"MANUAL_PHASE":"patch_selected" if a.action=="select" else "snapshotted"})
        elif a.action=="begin-start":
            req(loc==new and phase=="patch_selected","target is not selected")
            update_controller(state,dict(MANUAL_PHASE="patch_starting",DB_STATE_CHANGED="1",SYMLINK_SWITCHED="1"))
        print(json.dumps(proof,sort_keys=True))


if __name__=="__main__":
    os.umask(0o077)
    p=argparse.ArgumentParser()
    p.add_argument("action",choices=("preflight","accept","select","revert","begin-start"))
    p.add_argument("--receipt",type=Path)
    p.add_argument("--receipt-sha")
    p.add_argument("--scope",required=True,choices=("release","rehearsal"))
    p.add_argument("--review-sha",required=True)
    p.add_argument("--context-sha")
    try: run(p.parse_args())
    except (OSError,KeyError,ValueError) as e: sys.exit(str(e))
