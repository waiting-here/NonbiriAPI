"""Target interruption and wrong-peer cases specific to the new wire protocols."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile

from test_seed import check, fixture_source
import seed


def peer_fault(mode):
    import page_delta
    normal = page_delta.send
    if mode == "truncated":
        def truncated(wire, *args):
            wire.write(b"\x01")
            wire.flush()
            os._exit(31)
        page_delta.send = truncated
    elif mode == "wrong_payload":
        def substitute(wire, replies, source, *args):
            class Changed:
                def read(self, size):
                    data = source.read(size)
                    return data[:150] + bytes([data[150] ^ 1]) + data[151:]
            return normal(wire, replies, Changed(), *args)
        page_delta.send = substitute
    elif mode == "old_peer":
        raise SystemExit("unsupported requested protocol")
    sys.argv[1:] = sys.argv[3:]
    if mode == "interrupt_after_transfer":
        seed.finalize = lambda *unused: sys.exit(36)
    seed.main()
    if mode == "late_exit":
        sys.exit(33)


def partial_page_cases():
    import page_delta
    data = bytes(range(256)) * 2300
    unit = page_delta.BLOCK
    cases = ((b"", data[:512]), (data[:512], b""), (data[:511], data[:513]),
             (data[:unit+1536], data[:unit+513]),
             (data[:unit+512], data[:unit] + b"x"*9000))
    for base, final in cases:
        coarse = bytearray()
        expected = bytearray()
        for offset in range(0, len(base), unit):
            coarse.extend(hashlib.sha256(base[offset:offset+unit]).digest())
        for offset in range(0, min(len(base), len(final)), unit):
            part = final[offset:offset+unit]
            if base[offset:offset+unit] != part:
                for p in range(0, len(part), page_delta.PAGE):
                    stop = offset + min(len(part), p+page_delta.PAGE)
                    if stop <= len(base):
                        expected.extend(hashlib.sha256(base[offset+p:stop]).digest())
        wire = io.BytesIO()
        _, _, sent = page_delta.send(wire, io.BytesIO(expected), io.BytesIO(final),
                                     io.BytesIO(coarse), len(final), len(base))
        wire.seek(0)
        replies = io.BytesIO()
        observed = dict(fine_catalog_bytes=0)
        with tempfile.TemporaryFile() as saved:
            saved.write(base)
            saved.seek(0)
            rebuilt = b"".join(page_delta.receive(wire, replies, saved, len(final), len(base), observed))
        assert rebuilt == final and not wire.read()
        assert replies.getvalue() == expected and observed["fine_catalog_bytes"] == sent == len(expected)


def run(args, root):
    cli = [sys.executable, "-B", Path(seed.__file__)]
    inject = [sys.executable, "-B", Path(__file__), "_peer"]
    core, direct, _ = seed.helpers(args.custody_tools)
    seeds, local, remote, data, _, release, db, key, env, unit, rng = fixture_source(root, core, 8)
    saved = seeds / "base"
    trusted = core.digest(db)
    check(*cli, "prepare", "--database", db, "--sha256", trusted, "--seed-dir", saved)
    with sqlite3.connect(db) as connection:
        with connection.blobopen("example", "value", 2) as blob:
            blob.write(rng.randbytes(123))
    connection.close()
    snap = remote / "final"
    snap.mkdir()
    _, seal = direct.seal_source(core, snap, data, env, key, unit, release, "7"*40,
                                 json.loads(args.source_schema.read_bytes()),
                                 json.loads(args.target_schema.read_bytes()), args.kind)
    sender = ["send", "--custody-tools", args.custody_tools, "--directory", snap]
    partial_page_cases()
    passed = ["empty_and_partial_page_boundaries"]

    def receiver(mode, target, extra=()):
        dest = local / target
        dest.mkdir(mode=0o700, exist_ok=True)
        return ["receive", "--transfer", mode, "--seed-dir", saved, "--seed-sha256", trusted,
                "--directory", dest / snap.name, "--custody-tools", args.custody_tools,
                "--context-sha256", seal["context_sha256"], *extra, "--"]

    for mode in ("pages", "full"):
        faults = ["late_exit", "low_space", "wrong_seal", "old_peer"]
        if mode == "pages":
            faults.extend(["truncated", "wrong_payload", "wrong_selected_seed", "bad_catalog"])
        for fault in faults:
            target = mode + "-" + fault
            extras = {
                "low_space": ["--reserve-bytes", str(2**60)],
                "wrong_selected_seed": ["--seed-sha256", "f"*64],
                "wrong_seal": ["--context-sha256", "f"*64],
            }.get(fault, [])
            transport = [*cli, *sender]
            if fault in ("late_exit", "wrong_payload", "truncated", "old_peer"):
                transport = [*inject, fault, *sender]
            catalog = (saved / "blocks").read_bytes()
            if fault == "bad_catalog":
                (saved / "blocks").write_bytes(bytes([catalog[0] ^ 1]) + catalog[1:])
            try:
                check(*cli, *receiver(mode, target, extras), *transport, expect=False)
            finally:
                if fault == "bad_catalog":
                    (saved / "blocks").write_bytes(catalog)
            assert not (local / target / snap.name).exists()
            assert not (snap / "source.custody-accepted.json").exists()
            passed.append(target)

        target = mode + "-resume"
        check(*inject, "interrupt_after_transfer", *receiver(mode, target), *cli, *sender, expect=False)
        attempts = list((local / target).glob(".seed-attempt-*/final/transport.json"))
        assert len(attempts) == 1 and not (local / target / snap.name).exists()
        row = json.loads(check(*cli, "verify", "--attempt", attempts[0].parent, "--custody-tools",
                               args.custody_tools, "--context-sha256", seal["context_sha256"]))
        assert row["archive_sha256"] == core.digest(local / target / "final/source.tar.gz")
        passed.append(target)

    if args.legacy_helper:
        old = [sys.executable, "-B", args.legacy_helper]
        for label, rx, tx in (("new_receive_old_send", cli, old), ("old_receive_new_send", old, cli)):
            dest = local / label
            dest.mkdir()
            row = json.loads(check(*rx, "receive", "--directory", dest / "final", "--seed-dir", saved,
                                   "--custody-tools", args.custody_tools, "--context-sha256",
                                   seal["context_sha256"], "--", *tx, *sender))
            assert row["archive_sha256"] == core.digest(dest / "final/source.tar.gz")
            passed.append(label)
        check(*cli, *receiver("pages", "real_old_peer"), *old, *sender, expect=False)
        assert not (local / "real_old_peer/final").exists()
        passed.append("real_old_peer_rejects_pages")

    # Moving a sealed file back changes its ctime. A retry requires a new seal.
    key.rename(root / "held-key")
    check(*cli, *receiver("pages", "missing-member"), *cli, *sender, expect=False)
    (root / "held-key").rename(key)
    check(*cli, *receiver("pages", "old-seal-after-rename"), *cli, *sender, expect=False)
    assert not (local / "old-seal-after-rename/final").exists()
    passed.extend(["missing-member", "old-seal-after-rename"])
    assert core.digest(saved / "database") == trusted
    print(json.dumps(dict(passed=passed, baseline_intact=True)))


if __name__ == "__main__":
    if sys.argv[1:2] == ["_peer"]:
        peer_fault(sys.argv[2])
        sys.exit(0)
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("custody-tools", "source-schema", "target-schema"):
        parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--kind", required=True)
    parser.add_argument("--legacy-helper", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="wire-negative-") as tmp:
        run(args, Path(tmp))
