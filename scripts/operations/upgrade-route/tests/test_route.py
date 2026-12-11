"""Small route regression using the actual two ELFs, Git history and stated patch review."""
import argparse
import json
from pathlib import Path
import sys
import tempfile

sys.path.insert(0,str(Path(__file__).resolve().parent.parent))
from route import digest,evaluate


def main(a):
    trusted=json.loads(a.review.read_bytes())
    with tempfile.TemporaryDirectory() as t:
        receipt=Path(t)/"review.json"
        def eval_case(effect,scope="rehearsal",field="pending_operations",stale=False):
            r=json.loads(json.dumps(trusted))
            r["scope"]=scope
            r["decisions"][field]["effect"]=effect
            if stale:r["change_sha256"]="0"*64
            receipt.write_text(json.dumps(r))
            return evaluate(a.repo,receipt,digest(receipt),a.source,a.target,scope)[0]["route"]
        assert eval_case("compatible")=="original-database"
        assert eval_case("closure")=="explicit-closure"
        assert eval_case("conversion",field="accounting")=="conversion"
        for args,msg in ((("compatible","release"),"annotated release tag differs"),
                         (("compatible","rehearsal","configuration",True),"reviewed Git changes differ")):
            try: eval_case(*args)
            except ValueError as e: assert msg in str(e)
            else: raise AssertionError("misbound release accepted")
    print("original database, explicit closure, explicit conversion, untagged release and stale Git review: passed")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for n in ("repo","review","source","target"):p.add_argument("--"+n,type=Path,required=True)
    main(p.parse_args())
