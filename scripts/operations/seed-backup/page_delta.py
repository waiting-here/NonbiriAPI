"""Duplex negotiation for fixed-offset 256 KiB blocks with 4 KiB leaf pages."""
import hashlib
import io
import os

BLOCK = 256 << 10
PAGE = 4096
PER_WINDOW = 256
WINDOW = PER_WINDOW * BLOCK


def exact(stream, size):
    data = stream.read(size)
    if len(data) != size:
        raise ValueError("truncated page negotiation")
    return data


def selected(mask, i):
    return mask[i // 8] & (1 << (i % 8))


def mark(mask, i):
    mask[i // 8] |= 1 << (i % 8)


def page_offsets(size):
    return range(0, size, PAGE)


def send(wire, replies, source, coarse, size, seed_size):
    """Buffer one window to avoid another complete source scan or one RTT per block."""
    changed = 0
    catalog = 0
    coarse_changed = 0
    for offset in range(0, size, WINDOW):
        data = exact(source, min(WINDOW, size - offset))
        parts = [memoryview(data)[p:p + BLOCK] for p in range(0, len(data), BLOCK)]
        negotiate = bytearray((len(parts) + 7) // 8)
        equal = []
        for i, block in enumerate(parts):
            start = offset + i * BLOCK
            same = coarse.read(32) == hashlib.sha256(block).digest()
            equal.append(same)
            if not same:
                coarse_changed += len(block)
                if start < seed_size:
                    mark(negotiate, i)
        wire.write(negotiate)
        signatures = 0
        for i, block in enumerate(parts):
            if selected(negotiate, i):
                overlap = min(len(block), seed_size - offset - i * BLOCK)
                signatures += overlap // PAGE + int(overlap == len(block) and overlap % PAGE != 0)
        if any(negotiate):
            wire.flush()
        # Read the complete bounded reply before writing any payload. Both pipes
        # may be smaller than a window of digests on a slow SSH connection.
        reply = io.BytesIO(exact(replies, signatures * 32))
        for i, block in enumerate(parts):
            start = offset + i * BLOCK
            if equal[i]:
                wire.write(b"=")
                continue
            if not selected(negotiate, i):
                wire.write(b"+")
                wire.write(block)
                changed += len(block)
                continue
            count = (len(block) + PAGE - 1) // PAGE
            mask = bytearray((count + 7) // 8)
            literals = []
            for j, p in enumerate(page_offsets(len(block))):
                leaf = block[p:p + PAGE]
                if start + p + len(leaf) <= seed_size:
                    catalog += 32
                    if exact(reply, 32) == hashlib.sha256(leaf).digest():
                        continue
                mark(mask, j)
                literals.append(leaf)
                changed += len(leaf)
            wire.write(b"P")
            wire.write(mask)
            for leaf in literals:
                wire.write(leaf)
    return changed, coarse_changed, catalog


def receive(wire, replies, seed, size, seed_size, metrics):
    for offset in range(0, size, WINDOW):
        count = (min(WINDOW, size - offset) + BLOCK - 1) // BLOCK
        negotiate = exact(wire, (count + 7) // 8)
        # Send all requested hashes for this window together. No file cursor
        # moves while constructing the reply, including on a shortened tail.
        signatures = bytearray()
        for i in range(count):
            if selected(negotiate, i):
                start = offset + i * BLOCK
                length = min(BLOCK, size - start)
                if start >= seed_size:
                    raise ValueError("requested hashes beyond seed")
                expected = min(length, seed_size - start)
                old = os.pread(seed.fileno(), expected, start)
                if len(old) != expected:
                    raise ValueError("seed changed during page negotiation")
                for p in page_offsets(length):
                    n = min(PAGE, length - p)
                    if p + n <= len(old):
                        signatures.extend(hashlib.sha256(old[p:p + n]).digest())
        if signatures:
            replies.write(signatures)
            replies.flush()
            metrics["fine_catalog_bytes"] += len(signatures)
        for i in range(count):
            start = offset + i * BLOCK
            length = min(BLOCK, size - start)
            tag = exact(wire, 1)
            if tag == b"P" and selected(negotiate, i):
                leaves = (length + PAGE - 1) // PAGE
                mask = exact(wire, (leaves + 7) // 8)
                for j, p in enumerate(page_offsets(length)):
                    n = min(PAGE, length - p)
                    if selected(mask, j):
                        yield exact(wire, n)
                        seed.seek(n, os.SEEK_CUR)
                    else:
                        yield exact(seed, n)
            elif tag == b"=" and not selected(negotiate, i):
                yield exact(seed, length)
            elif tag == b"+" and not selected(negotiate, i):
                yield exact(wire, length)
                seed.seek(length, os.SEEK_CUR)
            else:
                raise ValueError("invalid page delta block")
