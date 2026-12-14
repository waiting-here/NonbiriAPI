"""Choose a patch route using the reviewed Git delta, actual release ELFs and their schema descriptors."""
import hashlib
import json
from pathlib import Path
import re
import subprocess

MODULE = "github.com/waiting-here/NonbiriAPI"
DOMAINS = ("configuration", "startup_recovery", "accounting", "pending_operations", "persisted_data")
FIELDS = ("format_version", "application_id", "user_version", "schema_version", "minimum_schema_version",
          "database_release", "schema_hash", "manifest_hash", "startup_policy")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def read(cmd):
    return subprocess.check_output(cmd, timeout=45)


def git(repo, *args):
    return read(["git", "-c", "safe.directory="+str(repo), "-C", repo, *args])


def change_id(repo, old, new):
    delta = git(repo, "diff-tree", "--raw", "-r", "-z", "--no-renames", "--no-abbrev", old, new)
    return hashlib.sha256(delta).hexdigest()


def inspect(repo, facts, exe, scope):
    commit = facts["commit"]
    require(re.fullmatch("[0-9a-f]{40}", commit) and digest(exe) == facts["binary_sha256"],
            "release binary differs from reviewed identity")
    info = read(["go", "version", "-m", exe]).decode().splitlines()
    for line in ("\tpath\t"+MODULE, "\tbuild\tvcs.revision="+commit, "\tbuild\tvcs.modified=false",
                 "\tbuild\tGOOS=linux", "\tbuild\tGOARCH=amd64", "\tbuild\tCGO_ENABLED=0"):
        require(info.count(line) == 1, "ELF build information differs: "+line.strip())
    if scope == "release":
        tag = facts["tag"]
        require(re.fullmatch(r"v\d+\.\d+\.\d+", tag) and
                git(repo, "tag", "--list", tag, "--format=%(objecttype)").strip() == b"tag" and
                git(repo, "rev-parse", "refs/tags/"+tag+"^{commit}").decode().strip() == commit,
                "annotated release tag differs")
        require(any(x.split("\t")[1:4] == ["mod", MODULE, tag] for x in info) and
                any("dist" in x.removeprefix("\tbuild\t-tags=").split(",") for x in info if x.startswith("\tbuild\t-tags=")),
                "expected signed-off release build with embedded sites")
    d = json.loads(read([exe, "maintenance", "schema-info", "--json"]))
    require(d["startup_policy"] == "exact" and d["minimum_schema_version"] == d["schema_version"]
            and d["application_id"] == 0x4e425249 and d["user_version"] == 2, "unsupported startup descriptor")
    for key, symbol in (("schema_hash","SchemaHash"), ("manifest_hash","ManifestHash")):
        src = git(repo,"show",commit+":internal/db/schema_manifest.go").decode()
        require(re.fullmatch("[0-9a-f]{64}",d[key]) and
                ('const PinnedGenerationTwo'+symbol+' = "'+d[key]+'"') in src, "source and ELF schema differ")
    contract = git(repo, "show", commit+":internal/lifecycle/contracts.go").decode()
    export = re.search(r"(?m)^\s*SchemaVersion\s*=\s*(\d+)\s*$", contract)
    require(export, "cannot establish export contract")
    return d, dict(commit=commit, tag=facts["tag"], schema_version=d["schema_version"],
                   schema_hash=d["schema_hash"], manifest_hash=d["manifest_hash"], export_version=int(export[1]))


def evaluate(repo, review, expected, source, target, scope):
    return evaluate_bytes(repo, review.read_bytes(), expected, source, target, scope)


def evaluate_bytes(repo, document, expected, source, target, scope):
    require(hashlib.sha256(document).hexdigest() == expected, "review differs from authenticated handoff")
    v = json.loads(document)
    require(v["kind"] == "reviewed-patch-route-v1" and v["scope"] == scope and scope in ("rehearsal", "release"),
            "review or requested scope differs")
    a, b = v["source"]["commit"], v["target"]["commit"]
    require(all(re.fullmatch("[0-9a-f]{40}", c) for c in (a,b)) and (a != b or scope == "rehearsal"),
            "invalid release pair")
    git(repo, "merge-base", "--is-ancestor", a, b)
    require(change_id(repo, a, b) == v["change_sha256"], "reviewed Git changes differ")
    domains = v["decisions"]
    require(set(domains) == set(DOMAINS) and all(d["basis"].strip() and d["effect"] in
            ("compatible","closure","conversion") for d in domains.values()), "incomplete compatibility review")
    sd, old = inspect(repo, v["source"], source, scope)
    td, new = inspect(repo, v["target"], target, scope)
    equal = all(sd[k] == td[k] for k in FIELDS) and old["export_version"] == new["export_version"]
    effects = {d["effect"] for d in domains.values()}
    route = "original-database" if equal else "conversion"
    if "conversion" in effects:
        route = "conversion"
    elif equal and "closure" in effects:
        require(all(k == "pending_operations" or d["effect"] != "closure" for k,d in domains.items()),
                "closure-only route supports pending-operation changes")
        route = "explicit-closure"
    return dict(scope=scope, route=route, source=old, target=new, old_sha256=v["source"]["binary_sha256"],
                server_sha256=v["target"]["binary_sha256"], review_sha256=expected), sd, td
