"""Small route regression using the actual two ELFs, Git history and stated patch review."""
import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from route import digest, evaluate, evaluate_bytes


def main(a):
    trusted = json.loads(a.review.read_bytes())
    expected = digest(a.review)
    evaluate(a.repo, a.review, expected, a.source, a.target, trusted["scope"])

    def eval_case(effect, scope="rehearsal", field="pending_operations", stale=False):
        r = deepcopy(trusted)
        r["scope"] = scope
        r["decisions"][field]["effect"] = effect
        if stale:
            r["change_sha256"] = "0" * 64
        document = json.dumps(r).encode()
        sha = hashlib.sha256(document).hexdigest()
        return evaluate_bytes(a.repo, document, sha, a.source, a.target, scope)[0]["route"]

    try:
        evaluate_bytes(a.repo, a.review.read_bytes() + b" ", expected, a.source, a.target, trusted["scope"])
    except ValueError as e:
        assert "review differs from authenticated handoff" in str(e)
    else:
        raise AssertionError("accepted changes to the reviewed input")

    assert eval_case("compatible") == "original-database"
    assert eval_case("closure") == "explicit-closure"
    assert eval_case("conversion", field="accounting") == "conversion"
    for args, msg in (
        (("compatible", "release"), "annotated release tag differs"),
        (("compatible", "rehearsal", "configuration", True), "reviewed Git changes differ"),
    ):
        try:
            eval_case(*args)
        except ValueError as e:
            assert msg in str(e)
        else:
            raise AssertionError("misbound release accepted")
    print("original database, explicit closure, explicit conversion, changed input, untagged release and stale Git review: passed")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    for n in ("repo", "review", "source", "target"):
        p.add_argument("--" + n, type=Path, required=True)
    main(p.parse_args())
