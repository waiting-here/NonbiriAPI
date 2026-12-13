"""Synthetic, single-process checks for optional candidate compaction."""
import contextlib
import gzip
import io
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import candidate
import compaction
import dual_upgrade
from common import DB, digest, load, publish, snapshot


SIMPLE = ("audit_access_events", "inactivity_runs", "inactivity_audits", "reward_campaigns",
          "image_capability_snapshots", "game_bluewhale_sessions")
COMPACT = ("--compact", "--reserve-bytes", "0")


class CompactTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        job = self.job = root / "job"
        job.mkdir(mode=0o700)
        self.source = job / "convert/database" / DB
        self.source.parent.mkdir(parents=True, mode=0o700)
        self.scratch = job / "compact.db"
        self.pack = job / "candidate.db.gz"
        self.decl = job / "candidate.json"
        with contextlib.closing(sqlite3.connect(self.source)) as db:
            db.executescript("""
                PRAGMA application_id=0x4E425249;
                PRAGMA user_version=2;
                PRAGMA journal_mode=WAL;
                CREATE TABLE schema_state(id INTEGER PRIMARY KEY, version INTEGER, release TEXT);
                INSERT INTO schema_state VALUES(1,64,'v1.6.0');
                CREATE TABLE items(id INTEGER PRIMARY KEY AUTOINCREMENT, b BLOB);
                INSERT INTO items VALUES(NULL,x'01'),(NULL,zeroblob(524288));
                DELETE FROM items WHERE id=2;
                CREATE TABLE model_pair_catalog(endpoint_key_id INTEGER, normalized_model_id TEXT,
                  PRIMARY KEY(endpoint_key_id,normalized_model_id));
                INSERT INTO model_pair_catalog(rowid,endpoint_key_id,normalized_model_id)
                  VALUES(1,1,'a'),(4,1,'b');
            """)
            for name in SIMPLE:
                db.executescript(f"CREATE TABLE {name}(id TEXT PRIMARY KEY);"
                                 f"INSERT INTO {name}(rowid,id) VALUES(1,'one'),(4,'four');")
        self.source.chmod(0o600)
        self.original = digest(self.source)
        target = dict(schema_version=64, database_release="v1.6.0", manifest_hash="a"*64,
                      application_id=0x4E425249, user_version=2)
        publish(root / "context.json", dict(target_schema=target))
        self.bind = dict(job="test", context_sha256=digest(root / "context.json"), target_manifest="a"*64,
                         target_version=64, target_release="v1.6.0", tool="fixture", source_version=63)
        publish(job / "job.json", dict(binding=self.bind, custody=str(root)))
        stdout = job / "apply-stdout.json"
        publish(stdout, dict(tool="fixture", status="converted", source_schema_version=63,
                             target_schema_version=64, target_manifest_hash="a"*64))
        publish(job / "apply.json", dict(binding=self.bind, action="apply", exit=0,
                                          database_state=snapshot(self.source.parent), stdout_sha256=digest(stdout)))

    def seal(self, *args):
        dual_upgrade.main(["seal", str(self.job), *args])

    def status(self):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.seal("--status")
        return json.loads(buf.getvalue())

    def test_compact_publish_replay_and_status(self):
        state = snapshot(self.source.parent)
        self.assertEqual(self.status()["phase"], "applied")
        self.assertFalse((self.job / "normalized.json").exists())
        self.assertEqual(snapshot(self.source.parent), state)
        self.seal(*COMPACT)
        decl = candidate.checked_candidate(self.job, self.bind)
        self.assertFalse(self.scratch.exists())
        self.assertEqual(self.status()["phase"], "sealed")
        self.assertTrue(self.status()["compact"])
        self.assertEqual(digest(self.source), self.original)
        record = load(self.job / "compact.json")
        self.assertEqual(self.original, record["source_sha256"])
        self.assertEqual(record["checked_rows"], {t: 2 for t in (*SIMPLE, "model_pair_catalog")})
        self.assertLess(decl["raw_bytes"], self.source.stat().st_size)
        restored = self.job / "independent.db"
        restored.write_bytes(gzip.decompress(self.pack.read_bytes()))
        self.assertEqual(digest(restored), decl["raw_sha256"])
        with contextlib.closing(sqlite3.connect(restored)) as db:
            self.assertEqual(db.execute("SELECT * FROM sqlite_sequence").fetchall(), [("items", 2)])
            self.assertEqual(db.execute("SELECT rowid FROM model_pair_catalog ORDER BY rowid").fetchall(), [(1,), (4,)])
        first = digest(self.decl)
        self.seal(*COMPACT)
        self.seal()
        self.assertEqual(first, digest(self.decl))

    def test_failure_before_build_keeps_plain_option(self):
        for args in (("--compact", "--reserve-bytes", str(1 << 62)), ("--compact", "--timeout-seconds", "0")):
            with self.assertRaises(ValueError):
                self.seal(*args)
        with patch("compaction.time") as clock, self.assertRaisesRegex(ValueError, "timed out"):
            clock.monotonic.side_effect = [0, 1801]
            self.seal(*COMPACT)
        self.assertFalse(self.decl.exists())
        self.assertEqual(digest(self.source), self.original)
        self.seal()
        self.assertEqual(load(self.decl)["raw_sha256"], self.original)
        self.assertNotIn("compact_sha256", load(self.decl))
        with self.assertRaisesRegex(ValueError, "ordinary candidate"):
            self.seal(*COMPACT)

    def test_restart_before_and_after_compact_receipt(self):
        with patch("compaction.publish", side_effect=lambda p, d: publish(p, d) if p.name != "compact.json"
                   else self.interrupt()), patch("compaction.discard_scratch"), self.assertRaises(InterruptedError):
            self.seal(*COMPACT)
        self.assertTrue(self.scratch.exists())
        self.assertFalse((self.job / "compact.json").exists())
        with patch("candidate.scan", side_effect=InterruptedError), self.assertRaises(InterruptedError):
            self.seal(*COMPACT)
        self.assertTrue(self.scratch.exists())
        self.assertEqual(self.status()["phase"], "packing")
        with patch("compaction.reader", side_effect=AssertionError("repeated VACUUM")):
            self.seal(*COMPACT)
        self.assertEqual(self.status()["phase"], "sealed")
        self.assertFalse(self.scratch.exists())

    @staticmethod
    def interrupt():
        raise InterruptedError()

    def test_bad_profiles_and_sequence_or_rowid_drift(self):
        checks = [(f"UPDATE {name} SET rowid=10 WHERE rowid=4", name)
                  for name in (*SIMPLE, "model_pair_catalog")]
        checks += [("UPDATE sqlite_sequence SET seq=0", "sequences"),
                   ("UPDATE schema_state SET version=65", "application schema"),
                   ("PRAGMA user_version=3", "user_version"),
                   ("PRAGMA application_id=0", "application_id"),
                   ("CREATE INDEX drift ON items(b)", "catalog")]
        real = compaction.reader
        for sql, reason in checks:
            @contextlib.contextmanager
            def altered(path, budget):
                if path == self.scratch:
                    path.chmod(0o600)
                    with contextlib.closing(sqlite3.connect(path)) as changed:
                        changed.executescript(sql)
                with real(path, budget) as db:
                    yield db

            with self.subTest(sql=sql), patch("compaction.reader", altered), self.assertRaisesRegex(ValueError, reason):
                self.seal(*COMPACT)
            self.assertFalse(self.decl.exists())
            self.assertEqual(digest(self.source), self.original)
        self.seal()
        self.assertEqual(load(self.decl)["raw_sha256"], self.original)

    def test_compact_receipt_cannot_be_detached(self):
        self.seal(*COMPACT)
        for name in ("apply.json", "normalized.json", "compact.json", "compact-intent.json"):
            path = self.job / name
            original = path.read_bytes()
            path.write_bytes(json.dumps(dict(json.loads(original), binding={})).encode())
            with self.subTest(name=name), self.assertRaises(ValueError):
                candidate.checked_candidate(self.job, self.bind)
            path.write_bytes(original)

    def test_unsealed_output_change_blocks_reuse_not_plain_sealing(self):
        with patch("candidate.scan", side_effect=InterruptedError), self.assertRaises(InterruptedError):
            self.seal(*COMPACT)
        self.scratch.chmod(0o600)
        with self.scratch.open("ab") as raw:
            raw.write(b"x")
        with self.assertRaisesRegex(ValueError, "changed"):
            self.seal(*COMPACT)
        self.seal()
        self.assertEqual(load(self.decl)["raw_sha256"], self.original)
        self.assertTrue(self.scratch.exists())

    def test_stop_after_declaration_rechecks_packed_bytes_then_releases_scratch(self):
        with patch("candidate.publish", side_effect=lambda p, d: publish(p, d) if p.name != "packed-state.json"
                   else self.interrupt()), self.assertRaises(InterruptedError):
            self.seal(*COMPACT)
        self.assertTrue(self.decl.exists())
        self.assertTrue(self.scratch.exists())
        self.assertFalse((self.job / "packed-state.json").exists())
        with patch("candidate.scan", wraps=candidate.scan) as scan:
            self.seal(*COMPACT)
            scan.assert_called_once()
        self.assertFalse(self.scratch.exists())
        self.decl.unlink()
        with self.assertRaisesRegex(ValueError, "sealed declaration missing"):
            self.seal()

    def test_unrecognized_files_left_for_review(self):
        self.scratch.write_bytes(b"unrelated")
        with self.assertRaisesRegex(ValueError, "unrecognized compaction files"):
            self.seal(*COMPACT)
        publish(self.job / "compact-intent.json", dict(binding={}))
        self.seal()
        self.assertEqual(load(self.decl)["raw_sha256"], self.original)
        self.assertEqual(self.scratch.read_bytes(), b"unrelated")


if __name__ == "__main__":
    unittest.main()
