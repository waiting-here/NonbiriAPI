"""The quick space report should remain useful with uncheckpointed data."""
import contextlib
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "database-size.py"


def report(path, *args):
    result = subprocess.run(
        [sys.executable, str(SCRIPT), *args, str(path)],
        capture_output=True, text=True, check=True,
    )
    return json.loads(result.stdout)


class DatabaseSize(unittest.TestCase):
    def test_reusable_pages_are_inside_the_file(self):
        with tempfile.TemporaryDirectory() as root:
            database = Path(root) / "working copy #1.db"
            with contextlib.closing(sqlite3.connect(database)) as conn:
                conn.executescript("""
                    PRAGMA auto_vacuum=NONE;
                    CREATE TABLE example(data BLOB);
                    INSERT INTO example VALUES (zeroblob(100000));
                    DELETE FROM example;
                """)
            result = report(database, "--summary-only")
            self.assertNotIn("tables", result)
            self.assertNotIn("indexes", result)
            self.assertGreater(result["freelist_bytes"], 0)
            self.assertEqual(result["total_file_bytes"], database.stat().st_size)
            self.assertEqual(result["nonfree_bytes"] + result["freelist_bytes"],
                             result["total_file_bytes"])

    def test_wal_is_included_once_and_its_committed_pages_are_visible(self):
        with tempfile.TemporaryDirectory() as root:
            live = Path(root) / "source.db"
            copy = Path(root) / "stopped.db"
            with contextlib.closing(sqlite3.connect(live)) as conn:
                conn.executescript("""
                    PRAGMA journal_mode=WAL;
                    PRAGMA wal_autocheckpoint=0;
                    CREATE TABLE example(data BLOB);
                    INSERT INTO example VALUES (zeroblob(80000));
                """)
                # The only writer has finished. Copy the database and committed WAL
                # without the disposable shared-memory index.
                shutil.copyfile(live, copy)
                wal = Path(str(copy) + "-wal")
                shutil.copyfile(str(live) + "-wal", wal)
                pages = conn.execute("PRAGMA page_count").fetchone()[0]
            size = copy.stat().st_size
            wal_size = wal.stat().st_size
            result = report(copy, "--summary-only")
            self.assertEqual(result["file_bytes"], dict(main=size, wal=wal_size, shm=0, journal=0))
            self.assertEqual(result["total_file_bytes"], size + wal_size)
            self.assertEqual(result["logical_bytes"], pages * result["page_size"])
            self.assertGreater(result["logical_bytes"], size)


if __name__ == "__main__":
    unittest.main()
