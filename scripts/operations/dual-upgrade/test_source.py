"""Exercise the handoff from an archive verifier without opening a live database."""
import os
from pathlib import Path
import tempfile
import unittest

from common import DB, digest, publish
from source import BASE, adopt_pair, pair_record


class VerifiedPair(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.folder, self.pair, self.job = root / "archive", root / "stage", root / "job"
        self.folder.mkdir()
        self.pair.mkdir(mode=0o700)
        archive = self.folder / "source.tar.gz"
        archive.write_bytes(b"fixture")
        self.receipt = dict(context_sha256="c" * 64, archive_sha256=digest(archive), archive_bytes=7)
        members = {}
        for name in BASE | {"database/" + DB + "-wal"}:
            members[name] = dict(size=len(name))
            if not name.startswith("previous-release/"):
                for role in ("audit", "convert"):
                    path = self.pair / role / name
                    path.parent.parent.mkdir(mode=0o700, exist_ok=True)
                    path.parent.mkdir(mode=0o700, exist_ok=True)
                    path.write_bytes(name.encode())
                    path.chmod(0o600)
        self.context = dict(snapshot_id="fixture", members=members)
        proof = self.pair / "pair.json"
        publish(proof, pair_record(self.pair, self.context, self.receipt))
        self.expected = digest(proof)

    def adopt(self):
        return adopt_pair(self.job, self.folder, self.context, self.receipt, self.pair, self.expected)

    def assert_refused(self):
        with self.assertRaises(ValueError):
            self.adopt()
        self.assertFalse(self.job.exists())
        self.assertTrue(self.pair.exists())

    def test_same_files_and_separate_copies(self):
        before = (self.pair / "audit/database" / DB).stat()
        archive, copies = self.adopt()
        self.assertEqual(archive[2], 7)
        self.assertEqual(copies, pair_record(self.job, self.context, self.receipt)["copies"])
        self.assertFalse(self.pair.exists())
        audit = self.job / "audit/database" / DB
        self.assertTrue(os.path.samestat(before, audit.stat()))
        self.assertFalse(audit.samefile(self.job / "convert/database" / DB))

    def test_replaced_sidecar_of_the_same_length(self):
        path = self.pair / "convert/database" / (DB + "-wal")
        other = self.pair / "replacement"
        other.write_bytes(b"x" * path.stat().st_size)
        other.chmod(0o600)
        other.replace(path)
        self.assert_refused()

    def test_unexpected_journal(self):
        (self.pair / "audit/database" / (DB + "-journal")).touch(mode=0o600)
        self.assert_refused()

    def test_another_custody_set(self):
        self.receipt["archive_sha256"] = "d" * 64
        self.assert_refused()

    def test_existing_job_remains_intact(self):
        self.job.mkdir(mode=0o700)
        with self.assertRaises(ValueError):
            self.adopt()
        self.assertTrue(self.pair.exists())
        self.assertEqual(list(self.job.iterdir()), [])

    def test_same_inode_under_two_names(self):
        path = self.pair / "convert/database" / DB
        path.unlink()
        os.link(self.pair / "audit/database" / DB, path)
        self.assert_refused()

    def test_incomplete_archive(self):
        (self.folder / "source.tar.gz").write_bytes(b"")
        self.assert_refused()
