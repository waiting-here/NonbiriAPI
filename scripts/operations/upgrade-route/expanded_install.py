"""Adopt only the same-volume raw inode received and signed into this job's authorization."""
import os
from pathlib import Path

import compressed_snapshot as core


def admission_args(op):
    """Bind the raw-only handoff to the closed controller and its keep route."""
    r = core.load(op.store / "received.json")
    if r.get("storage") != "expanded-only":
        return []
    strategy = op.args.strategy if op.args.action == "register" else core.load(op.active)["strategy"]
    core.require(strategy == "keep", "expanded-only transfer must keep the original")
    raw = validate_location(op, r["expanded"])
    if not os.path.lexists(raw):
        intent = op.journal / "install-intent.json"
        core.require(op.args.action == "install" and intent.exists()
                     and core.load(intent) == dict(active_sha=core.digest(op.active), raw_sha256=op.c["raw_sha256"]),
                     "missing verified stage outside the registered install")
        final = op.dbdir / "nonbiriapi.db"
        core.require(os.path.lexists(op.tmp) != os.path.lexists(final), "missing or ambiguous adopted target")
        raw = op.tmp if os.path.lexists(op.tmp) else final
    return ["--keep-expanded", str(raw)]


def source(op,a):
    if a["strategy"]!="keep": return None
    r=core.load(op.store/"received.json")
    return r.get("expanded")


def validate_location(op,s):
    raw=core.canonical(s["path"])
    p=core.private_directory(raw.parent)
    core.require(raw.name=="database" and p.name=="expanded-"+core.digest(op.store/"candidate.json") and
                 p.stat().st_dev==op.dbdir.stat().st_dev and
                 all(d!=p and d not in p.parents and p not in d.parents for d in (op.stage,op.dbdir,op.store,op.snap)),
                 "expanded storage must be a distinct private directory on the actual data volume")
    return raw


def matches(p,expected,moved=False):
    v=core.regular(p)
    actual=[v[k] for k in ("dev","ino","size","mtime_ns","ctime_ns")]
    return actual[:4]==expected[:4] if moved else actual==expected


def available(op,a):
    s=source(op,a)
    if not s: return False
    core.require(matches(validate_location(op,s),s["state"]),"received raw database changed before release")
    return True


def adopt(op,a,tag):
    s=source(op,a)
    if not s: return
    raw=validate_location(op,s)
    core.require(not list(op.dbdir.iterdir()) and op.tmp.exists()!=raw.exists(),"ambiguous expanded target")
    if raw.exists():
        core.require(matches(raw,s["state"]),"received raw database changed before cutover")
        os.rename(raw,op.tmp)
    else:
        # A crash between rename and target-ready left no post-rename
        # identity. Recheck the contents on this recovery path only.
        core.require(matches(op.tmp, s["state"], True) and core.digest(op.tmp) == op.c["raw_sha256"],
                     "interrupted adoption changed the target")
    core.sync_dir(raw.parent)
    core.sync_dir(op.stage)
    core.require(matches(op.tmp,s["state"],True),"staged raw inode differs from received file")
    old=op.ids["nonbiriapi.db"]
    with op.tmp.open("rb") as f:
        os.fchown(f.fileno(),old["uid"],old["gid"])
        os.fchmod(f.fileno(),old["mode"] & 0o7777)
        os.fsync(f.fileno())
    core.save(op.journal/"target-ready.json",dict(**tag,file=core.regular(op.tmp)))
