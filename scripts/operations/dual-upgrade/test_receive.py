"""Small offline receiver checks. Run with python3 -B -m unittest test_receive."""
import gzip
import hashlib
import io
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import dual_upgrade
from common import digest, load, publish


class ReceiveTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.store = root / "store"
        self.store.mkdir(mode=0o700)
        self.pack = self.store / "candidate.db.gz"
        self.receipt = self.store / "received.json"
        self.decl = root / "candidate.json"
        raw = b"sample database" * 100_000
        self.wire = gzip.compress(raw, mtime=0)
        self.candidate = dict(kind="dual-upgrade-candidate-v1", binding={"job": "fixture"},
                              service_started=False, raw_bytes=len(raw), gzip_bytes=len(self.wire),
                              raw_sha256=hashlib.sha256(raw).hexdigest(),
                              gzip_sha256=hashlib.sha256(self.wire).hexdigest())

    def receive(self, wire, reserve=4096, extra=()):
        publish(self.decl, self.candidate)
        with patch("sys.stdin", SimpleNamespace(buffer=wire)):
            dual_upgrade.main(["receive", str(self.store), "--candidate", str(self.decl),
                               "--candidate-sha", digest(self.decl), "--reserve-bytes", str(reserve), *extra])

    def test_reserve_before_and_during_transfer(self):
        stream = io.BytesIO(self.wire)
        for reserve in (-1, 1 << 62):
            with self.assertRaises(ValueError):
                self.receive(stream, reserve)
            self.assertEqual(stream.tell(), 0)
        space = [SimpleNamespace(free=1 << 30), SimpleNamespace(free=4096)]
        with patch("candidate.shutil.disk_usage", side_effect=space), self.assertRaisesRegex(ValueError, "reserve"):
            self.receive(stream)
        self.assertFalse(self.receipt.exists())
        self.assertFalse(self.pack.exists())
        self.receive(io.BytesIO(self.wire))
        self.assertEqual(digest(self.pack), self.candidate["gzip_sha256"])
        self.assertEqual(load(self.receipt)["raw_sha256"], self.candidate["raw_sha256"])

    def test_readback_and_resume(self):
        def bad_readback(path):
            return "0" * 64 if path.name.endswith(".partial") else digest(path)

        with patch("candidate.digest", side_effect=bad_readback), self.assertRaisesRegex(ValueError, "sealed bytes"):
            self.receive(io.BytesIO(self.wire))
        self.assertFalse(self.receipt.exists())
        self.receive(io.BytesIO(self.wire))
        # Simulate interruption between publishing the file and the receipt.
        self.receipt.unlink()
        self.receive(io.BytesIO())
        self.assertEqual(load(self.receipt)["gzip_sha256"], digest(self.pack))
        self.pack.chmod(0o600)
        self.pack.write_bytes(self.wire[:-1])
        with self.assertRaises(ValueError):
            self.receive(io.BytesIO())

    def test_wrong_raw_digest_rejected_on_stream_and_after_interruption(self):
        self.candidate["raw_sha256"] = "0" * 64
        with self.assertRaises(ValueError):
            self.receive(io.BytesIO(self.wire))
        self.pack.write_bytes(self.wire)
        self.pack.chmod(0o400)
        with self.assertRaises(ValueError):
            self.receive(io.BytesIO())
        self.assertFalse(self.receipt.exists())

    def test_expanded_receipt(self):
        parent = self.store.parent / "expanded"
        parent.mkdir(mode=0o700)
        self.receive(io.BytesIO(self.wire), extra=("--expand-in", str(parent)))
        raw = Path(load(self.receipt)["expanded"]["path"])
        self.assertEqual(digest(raw), self.candidate["raw_sha256"])
        self.assertEqual(digest(self.pack), self.candidate["gzip_sha256"])


if __name__ == "__main__":
    unittest.main()
