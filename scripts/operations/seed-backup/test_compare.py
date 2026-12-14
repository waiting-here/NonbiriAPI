"""Exercise all three real custody paths on isolated synthetic SQLite files."""
import argparse
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time
import seed
import compare_transfer
from test_seed import check, fixture_source


def run(root, args):
    core, direct, _ = seed.helpers(args.custody_tools)
    # More than a 64 MiB negotiation window exercises a second window without
    # holding two complete SQL databases or a complete wire stream in memory.
    rows = 520 if args.multiwindow else 72
    seeds, _, remote, data, _, release, database, key, env, unit, rng = fixture_source(root, core, rows)
    cli = [sys.executable, "-B", Path(seed.__file__).absolute()]
    old = core.digest(database)
    saved = seeds / "trusted"
    check(*cli, "prepare", "--database", database, "--sha256", old, "--seed-dir", saved)
    case_rows = []
    acknowledged = {}
    for distribution in (("spread",) if args.multiwindow else ("nearby", "spread", "shrink")):
        with sqlite3.connect(database) as db:
            if distribution == "shrink":
                db.execute("PRAGMA journal_mode=DELETE")
                db.execute("DELETE FROM example WHERE rowid > 8")
                db.commit()
                db.execute("VACUUM")
            else:
                db.execute("PRAGMA journal_mode=DELETE")
                changes = rows if args.multiwindow else 12
                for i in range(changes):
                    row = 2 if distribution == "nearby" else 1+i*(rows//changes)
                    with db.blobopen("example", "value", row) as blob:
                        blob.seek((i%24)*4096)
                        blob.write(rng.randbytes(512))
                if distribution == "spread":
                    db.execute("INSERT INTO example VALUES (?)", (rng.randbytes(65536),))
        db.close()
        if distribution != "shrink":
            check(sys.executable, "-c", """import os,sqlite3,sys
c=sqlite3.connect(sys.argv[1]);c.execute('PRAGMA journal_mode=WAL')
c.execute('INSERT INTO example VALUES (?)',(sys.argv[2],));c.commit();os._exit(0)""", database, distribution)
        key.write_bytes(("rotated synthetic key "+distribution).encode())
        env.write_bytes(("conditional fixture environment "+distribution).encode())
        snap = remote / distribution
        snap.mkdir()
        start = time.monotonic()
        context, seal = direct.seal_source(core, snap, data, env, key, unit, release, "7"*40,
                    json.loads(args.source_schema.read_bytes()), json.loads(args.target_schema.read_bytes()), args.kind)
        seal_time = time.monotonic()-start
        sentinel = root / (distribution + "-check.json")
        sentinel.write_text(json.dumps(dict(query="SELECT COUNT(*) FROM example WHERE value=?", parameters=[distribution],
                                            expected_row=[int(distribution != "shrink")])))
        compare = [sys.executable, "-B", Path(compare_transfer.__file__).absolute(), "--seal", snap, "--work-dir", root / distribution,
                   "--custody-tools", args.custody_tools, "--context-sha256", seal["context_sha256"], "--seed-dir", saved,
                   "--restore-check", sentinel, "--seal-seconds", str(seal_time),
                   "--up-bytes-per-second", str(args.up), "--down-bytes-per-second", str(args.down)]
        output = subprocess.check_output(compare, timeout=220)
        results = [json.loads(line) for line in output.splitlines()]
        acknowledged[distribution] = results[2]["receipt"]["receipt_sha256"]
        assert len({r["archive_sha256"] for r in results}) == 1
        assert all(r["receipt"]["archive_bytes"] == results[0]["receipt"]["archive_bytes"] for r in results)
        assert results[2]["receipt"]["changed_database_bytes"] <= results[1]["receipt"]["changed_database_bytes"]
        if distribution != "shrink":
            assert Path(str(database)+"-wal").exists() and Path(str(database)+"-shm").exists()
            assert results[2]["receipt"]["changed_database_bytes"] < results[1]["receipt"]["changed_database_bytes"]
        else:
            assert all(not Path(str(database)+side).exists() for side in ("-wal","-shm"))
        assert all(r["restored_bytes"] >= database.stat().st_size for r in results)
        # Re-restore pages with both the stopped original and seed unavailable.
        # Other independently accepted archives are also temporarily moved away.
        out = root / distribution
        bundle = out / "pages/receiver" / snap.name
        hidden = [(database.parent.parent, root/"held-original"), (saved, root/"held-seed"),
                  (out/"full", root/"held-full"), (out/"coarse", root/"held-coarse")]
        for a,b in hidden:
            a.rename(b)
        try:
            compare_transfer.restore(core, direct, bundle, acknowledged[distribution], out/"independent", 1 << 28, sentinel)
        finally:
            for a,b in reversed(hidden):
                b.rename(a)
        for result in results:
            result["distribution"] = distribution
            result.pop("context_sha256")
            result.pop("archive_sha256")
            case_rows.append(result)
    if not args.multiwindow:
        # Restore two successive stopped snapshots. Hide every canonical input
        # name and every other trial directory, leaving only the chosen bundle.
        for generation in ("nearby", "spread"):
            selected = root / generation / "pages/receiver" / generation
            private = root / ("only-" + generation)
            private.mkdir()
            alone = private / generation
            selected.rename(alone)
            hidden = [(root / name, root / ("held-" + name))
                      for name in ("nearby", "spread", "shrink", "stopped", "seeds", "remote")]
            try:
                for original, away in hidden:
                    original.rename(away)
                dest = root / ("generation-restored-" + generation)
                record = alone / "transport.json"
                previous = record.read_bytes()
                changed = json.loads(previous)
                next(iter(changed["directories"].values()))["mode"] = 0o777
                core.save(record, changed, replace=True)
                try:
                    compare_transfer.restore(core, direct, alone, acknowledged[generation], dest, 1 << 28, None)
                except ValueError:
                    assert not dest.exists()
                else:
                    raise AssertionError("unacknowledged restoration permissions accepted")
                record.write_bytes(previous)
                compare_transfer.restore(core, direct, alone, acknowledged[generation], dest,
                                         1 << 28, root / (generation + "-check.json"))
                keys = list((dest / "installed").glob("*/master.key"))
                assert len(keys) == 1 and keys[0].read_bytes() == ("rotated synthetic key " + generation).encode()
            finally:
                for original, away in reversed(hidden):
                    if away.exists():
                        away.rename(original)
                alone.rename(selected)
    for row in case_rows:
        print(json.dumps(row, sort_keys=True))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    for name in ("custody-tools", "source-schema", "target-schema"):
        p.add_argument("--"+name, type=Path, required=True)
    p.add_argument("--kind", required=True)
    p.add_argument("--multiwindow", action="store_true")
    p.add_argument("--up", type=int, default=0)
    p.add_argument("--down", type=int, default=0)
    args = p.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="custody-compare-") as tmp:
        run(Path(tmp), args)
