#!/usr/bin/env python3
"""Measure table, index and free space on a stopped database or an isolated consistent copy."""
import argparse
import contextlib
import json
from pathlib import Path
import sqlite3
import sys
import time


def measure(path):
    uri = path.resolve(strict=True).as_uri() + "?mode=ro"
    started = time.monotonic()
    with contextlib.closing(sqlite3.connect(uri, uri=True, timeout=5)) as conn:
        conn.execute("PRAGMA query_only=ON")
        conn.execute("BEGIN")
        page_size = conn.execute("PRAGMA page_size").fetchone()[0]
        pages = conn.execute("PRAGMA page_count").fetchone()[0]
        free_pages = conn.execute("PRAGMA freelist_count").fetchone()[0]
        owners = {name: (table, kind) for name, table, kind in conn.execute(
            "SELECT name,tbl_name,type FROM sqlite_schema WHERE rootpage>0")}
        owners["sqlite_schema"] = ("sqlite_schema", "table")
        tables = {}
        indexes = []
        for name, size, unused in conn.execute("SELECT name,pgsize,unused FROM dbstat WHERE aggregate=1"):
            owner, kind = owners[name]
            table = tables.setdefault(owner, dict(name=owner, table_bytes=0, index_bytes=0, unused_btree_bytes=0))
            table["index_bytes" if kind == "index" else "table_bytes"] += size
            table["unused_btree_bytes"] += unused
            if kind == "index":
                indexes.append(dict(name=name, table=owner, bytes=size, unused_btree_bytes=unused))
    for table in tables.values():
        table["total_bytes"] = table["table_bytes"] + table["index_bytes"]
    allocated = sum(table["total_bytes"] for table in tables.values())
    return dict(sqlite_version=sqlite3.sqlite_version, page_size=page_size, logical_bytes=pages*page_size,
                free_pages=free_pages, freelist_bytes=free_pages*page_size, btree_bytes=allocated,
                other_bytes=(pages-free_pages)*page_size-allocated, seconds=round(time.monotonic()-started, 3),
                tables=sorted(tables.values(), key=lambda table: (-table["total_bytes"], table["name"])),
                indexes=sorted(indexes, key=lambda index: (-index["bytes"], index["name"])))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path, help="stopped working copy, with its matching SQLite sidecars")
    args = parser.parse_args()
    try:
        print(json.dumps(measure(args.database), indent=2))
    except (OSError, sqlite3.Error) as error:
        sys.exit(f"Could not measure database space: {error}")
