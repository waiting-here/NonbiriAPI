"""Compatibility evidence belonging to this generated kit."""
import contextlib
import hashlib
import json
from pathlib import Path
import re
import sqlite3
from schema_catalog import catalog_digest

ROOT=Path(__file__).resolve().parent
IDENTITY=json.loads((ROOT/"release-identity.json").read_bytes())
SOURCE,TARGET=IDENTITY["source"],IDENTITY["target"]
SOURCE_VERSION,TARGET_VERSION=SOURCE["schema_version"],TARGET["schema_version"]
OLD=json.loads((ROOT/"source-schema.json").read_bytes())
NEW=json.loads((ROOT/"target-schema.json").read_bytes())


def require_bound():
    review=(ROOT/"review.json").read_bytes()
    r=json.loads(review)
    if (hashlib.sha256(review).hexdigest()!=IDENTITY["review_sha256"] or IDENTITY["route"]!="original-database"
        or r["scope"]!=IDENTITY["scope"] or any(d["effect"]!="compatible" for d in r["decisions"].values())
        or any(r[k]["commit"]!=IDENTITY[k]["commit"] or r[k]["binary_sha256"]!=IDENTITY[h]
               for k,h in (("source","old_sha256"),("target","server_sha256")))):
        raise ValueError("patch review binding differs")


def binding():
    return {k:IDENTITY[k] for k in ("scope","route","review_sha256","old_sha256","server_sha256")}


def check_context(ctx):
    require_bound()
    if (ctx.get("patch_review")!=binding() or ctx["source_commit"]!=SOURCE["commit"] or ctx["target_commit"]!=TARGET["commit"]
        or ctx["source_schema"]!=OLD or ctx["target_schema"]!=NEW
        or ctx["members"]["previous-release/nonbiriapi"]["sha256"]!=IDENTITY["old_sha256"]
        or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}",ctx["snapshot_id"])):
        raise ValueError("stopped source differs from this reviewed release pair")


def check_database(db):
    # Read the stopped main file and its final committed WAL through SQLite before sealing inode metadata.
    with contextlib.closing(sqlite3.connect(db.resolve().as_uri()+"?mode=ro",uri=True,timeout=0)) as conn:
        conn.execute("PRAGMA query_only=ON")
        actual=conn.execute("SELECT version,release FROM schema_state WHERE id=1").fetchone()
        if (actual!=(OLD["schema_version"],OLD["database_release"]) or catalog_digest(conn)!=IDENTITY["catalog_sha256"] or
            conn.execute("PRAGMA application_id").fetchone()!=(OLD["application_id"],) or
            conn.execute("PRAGMA user_version").fetchone()!=(OLD["user_version"],)):
            raise ValueError("stopped database does not have the reviewed schema")
