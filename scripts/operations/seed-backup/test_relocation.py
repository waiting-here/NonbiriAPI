"""Small stream-integrity checks for either native endpoint."""
import hashlib
import io
import unittest
import relocate_custody as relocate


class Fragmented(io.BytesIO):
    def read(self, size=-1):
        return super().read(min(5, size))


class WireTest(unittest.TestCase):
    def test_exact_extent(self):
        data = b"synthetic archive bytes"
        digest = hashlib.sha256(data).hexdigest()
        out = io.BytesIO()
        relocate.copy_exact(Fragmented(data), out, len(data), digest)
        self.assertEqual(out.getvalue(), data)
        for bad in (data[:-1], data + b"X", data[:-1] + b"X"):
            with self.subTest(size=len(bad)), self.assertRaises(ValueError):
                relocate.copy_exact(Fragmented(bad), io.BytesIO(), len(data), digest)

    def test_metadata_split_at_pipe_boundary(self):
        self.assertEqual(relocate.read_exact(Fragmented(b"1234567890XYZ"), 10), b"1234567890")
        with self.assertRaises(ValueError):
            relocate.read_exact(Fragmented(b"short"), 20)


if __name__ == "__main__":
    unittest.main()
