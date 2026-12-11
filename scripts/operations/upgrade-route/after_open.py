"""Export the controller's selected target after a successful dual-copy deployment."""
import argparse
from pathlib import Path
import sys

import compressed_snapshot as core
import direct_source as direct
from host_gate import controller, deployed_lock, host_writer
import release_identity as release


def export(root, expected):
    root=core.private_directory(root)
    anchor=core.load(root/"host-controller.json")
    lock=Path(anchor["lock"])
    li=core.private_file(lock)
    core.require(anchor["controller_sha256"]==core.digest(root/"common.sh") and anchor["state"]==str(root/"state.sh")
                 and (li["dev"],li["ino"])==(anchor["lock_dev"],anchor["lock_ino"]),"wrong anchored controller")
    with deployed_lock(lock),host_writer(root):
        s=controller(root/"state.sh")
        snap=core.private_directory(s["BACKUP_PATH"])
        core.require(s["MANUAL_PHASE"]=="complete" and all(s[k]=="1" for k in
                  ("OPEN_INTENT","PUBLIC_OPENED","DEPLOYMENT_COMMITTED","SYMLINK_SWITCHED","NEW_SERVICE_STARTED"))
                  and s["FAILED"]=="0" and s["SOURCE_RESTORE_STARTED"]=="0" and s["SNAPSHOT_ID"]==snap.name
                  and (snap/"deployment.phase").read_text().strip()=="complete","target deployment not complete")
        ctx,em=direct.verify_bound(core,snap,s["SOURCE_COMMIT"],s["TARGET_COMMIT"],s["SNAPSHOT_SHA"],s["ARCHIVE_SHA"])
        release.check_context(ctx)
        terminal=core.load(snap/"terminal.json")
        forbidden=core.load(snap/"restore-forbidden.json")
        for record in (terminal,forbidden):
            core.require(all(record[k]==v for k,v in direct.identity(ctx).items()) and
                         record["archive_sha256"]==s["ARCHIVE_SHA"] and record["context_sha256"]==s["SNAPSHOT_SHA"],
                         "wrong completed source")
        core.require(terminal["kind"]=="release-direct-source-terminal-v1" and terminal["phase"]=="complete" and
                     terminal["committed"] is True and terminal["acceptance_sha256"]==core.digest(snap/"source.custody-accepted.json")
                     and forbidden["reason"] in ("open_intent","local_committed"),"opening or acceptance evidence differs")
        active=snap/"v152-host/active.json"
        reg=core.load(active)
        installed=core.load(active.parent/"installed.json")
        core.require(core.digest(active)==installed["active_sha"]==expected and
                     reg["snapshot"]==snap.name and reg["context_sha256"]==s["SNAPSHOT_SHA"] and
                     reg["custody"]==core.digest(snap/"received-source.local-custody.json") and
                     Path(anchor["current_link"]).resolve(strict=True)==Path(s["NEW_RELEASE"]) and
                     core.regular(Path(s["NEW_RELEASE"])/"nonbiriapi")==reg["target_file"] and
                     s["ARTIFACT_SHA256"]==release.IDENTITY["server_sha256"],"selected target differs")
        value=dict(kind="opened-dual-candidate-v1",scope=release.IDENTITY["scope"],registration_sha256=expected,
                   terminal_sha256=core.digest(snap/"terminal.json"),authorization_sha256=reg["authorization"],
                   candidate_sha256=reg["candidate"],job=reg["job"],snapshot=snap.name,source=s["SOURCE_COMMIT"],
                   target=s["TARGET_COMMIT"],archive_sha256=s["ARCHIVE_SHA"],context_sha256=s["SNAPSHOT_SHA"],
                   server_sha256=s["ARTIFACT_SHA256"],custody_sha256=reg["custody"],raw_sha256=installed["raw_sha256"])
        out=active.parent/"opened-selection.json"
        if out.exists(): core.require(core.load(out)==value,"different selection already exported")
        else: core.save(out,value)
        print(core.digest(out))


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--registration-sha",required=True)
    a=p.parse_args()
    try: export(Path(__file__).resolve().parent.parent,a.registration_sha)
    except (KeyError,OSError,ValueError) as e: sys.exit(str(e))
