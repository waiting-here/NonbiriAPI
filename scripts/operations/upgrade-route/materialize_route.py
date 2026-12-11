"""Prepare an isolated same-structure release kit from the reviewed v1.5.2 direct-source format."""
import argparse
import json
import os
from pathlib import Path
import shutil
import sqlite3
import contextlib
import sys
import tempfile

HERE = Path(__file__).resolve().parent
from route import digest, evaluate, require
from schema_catalog import catalog_digest
sys.path.insert(0,str(HERE.parent/"dual-upgrade"))
from boot import server_run

PINS = {
    "compressed_snapshot.py":"ec359bd5ccf39acb34a1fa6c1f59e4dd0270a54bcc0d897403bfe4d931b4a3ff",
    "direct_source.py":"a6528b7f1869a90691d86b541c416318fd6dc199e84f03cf7a84d420c9467d90",
    "direct_cli.py":"db78fb0ed38ded36d2614dd42888f344515bc203d29540de6897116f04a924c2",
    "pigz_stream.py":"c7043585d763b9022410e25e6ac72d4ab02e6ef178842baca8f2db5114447df2",
    "pigz-2.8":"6990a6c16821b41e5765031b9925f4e6ff5764c49d6fe0644125f7277f16512d",
    "host_gate.py":"cb3d1fc3754e85e30c21cf549fdd6f5de5d683d1ef804a2ef7facf3692e0c993",
    "host_anchor.py":"70bc6266bb046115a8d93d1dbc0b3c4e88393d0c639a0d517ed66de35dd5d732",
    "restore_evidence.py":"befc482edd39fe9354881a9812800e1bd236b5426911c443b22392fb20734602",
    "receive_full.py":"8c97c55a94a95db0748823b4d6c604bd46d170dc54f747798e14cd329ed6a404",
}

def materialize(args):
    i, old, new = evaluate(args.repo,args.review,args.review_sha,args.source,args.target,args.scope)
    print(json.dumps(i,sort_keys=True),flush=True)
    require(i["route"]=="original-database","use the indicated explicit offline route")
    require(not os.path.lexists(args.out),"select a new kit directory")
    with tempfile.TemporaryDirectory(dir=args.out.parent) as scratch:
        kit = Path(scratch)/"kit"
        kit.mkdir(mode=0o700)
        for name, want in PINS.items():
            require(digest(args.base/name)==want,"unexpected direct-source helper: "+name)
            shutil.copy2(args.base/name,kit/name)
        # Compile a reference before the window using the selected application itself.
        with tempfile.TemporaryDirectory(prefix="patch-schema-") as ref:
            fresh=Path(ref)
            key=fresh/"key"
            key.write_bytes(os.urandom(32))
            server_run(fresh,args.target,key,60)
            with contextlib.closing(sqlite3.connect((fresh/"nonbiriapi.db").as_uri()+"?mode=ro",uri=True)) as con:
                i["catalog_sha256"]=catalog_digest(con)
        for name in ("release_identity.py","schema_catalog.py","patch_accept.py","patch_host.py","patch_phase.sh"):
            shutil.copyfile(HERE/name,kit/name)
        for name,value in (("release-identity.json",i),("source-schema.json",old),("target-schema.json",new),
                           ("pigz-settings.json",{"threads":2})):
            (kit/name).write_text(json.dumps(value,sort_keys=True)+"\n")
        shutil.copyfile(args.review,kit/"review.json")
        p=kit/"compressed_snapshot.py"
        src=p.read_text()
        start=src.index('    require(value.get("source_commit")')
        stop=src.index('    members = value["members"]',start)
        p.write_text(src[:start]+'    release.check_context(value)\n'+src[stop:])
        p=kit/"direct_source.py"
        src=p.read_text().replace('"version": 1, "kind": archive_kind,',
                                  '"version": 1, "kind": archive_kind, "patch_review": core.release.binding(),')
        p.write_text(src)
        p=kit/"host_gate.py"
        src=p.read_text().replace('("snapshotted","host_releasing","host_released","host_installing","applied")',
                                  '("snapshotted","patch_selected")')
        src=src.replace('link.resolve(strict=True)==Path(paths["release"])',
                        'link.resolve(strict=True) in (Path(paths["release"]),Path(s["NEW_RELEASE"]))')
        p.write_text(src)
        p=kit/"direct_cli.py"
        src=p.read_text().replace('        context, proof = direct.seal_source(',
                  '        release.check_database(Path(args[1])/"nonbiriapi.db")\n        context, proof = direct.seal_source(')
        p.write_text(src)
        (kit/"pigz-2.8").chmod(0o755)
        os.rename(kit,args.out)

if __name__=="__main__":
    os.umask(0o077)
    p=argparse.ArgumentParser(description=__doc__)
    for n in ("repo","base","review","source","target","out"):
        p.add_argument("--"+n,type=lambda s:Path(s).resolve(),required=True)
    p.add_argument("--review-sha",required=True)
    p.add_argument("--scope",choices=("rehearsal","release"),required=True)
    try: materialize(p.parse_args())
    except (OSError,KeyError,ValueError) as e: sys.exit(str(e))
