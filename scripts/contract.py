#!/usr/bin/env python3
"""The contract ledger: how a protected file changes on purpose.

.claude/contract-changes.json names the commit whose protected files are the contract ("base") and lists every
deliberate change since: the date, why, and the exact content each file must now have. scripts/gate.py fails when a
protected file differs from that. A deliberate change is:

    python3 scripts/contract.py open --why "ADR-0014 raises the slot limit" spec/params.json docs/spec/server.md
    ... edit those files (scripts/guard-protected.py lets the Edit tool touch open paths only) ...
    python3 scripts/contract.py close

After an implementer agent returns, the session that started it runs the start commit's copy of this file:

    git show <start>:scripts/contract.py | python3 -I - unchanged <start>

This catches slips and shortcuts: an edit nobody noticed, or one nobody explained. It is not a lock. Anyone who can
write to the repository can change this file, or declare a bad change with a good reason. The reviewed diff is the
real control; the ledger, and the warnings CI prints from it, make sure the reviewer sees every contract change.
"""
import sys

if __name__ == "__main__":  # look in this folder last, so a json.py planted here cannot replace the real one
    sys.path.append(sys.path.pop(0))
import datetime
import fnmatch
import hashlib
import json
import os
import subprocess

HERE = globals().get("__file__", "")
if os.path.isfile(HERE):
    ROOT = os.path.dirname(os.path.dirname(os.path.abspath(HERE)))
else:  # read from stdin; outside a repository this raises, and nothing is compared
    ROOT = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True, check=True).stdout.strip()
LEDGER = ".claude/contract-changes.json"
OPEN = "open"
# Untracked files under a protected path that are nobody's contract. Only disk() skips them: the edit hook does not.
LOCAL = (".claude/settings.local.json", ".claude/worktrees/*", "*/.ds_store")


def git(*args, root=ROOT):
    return subprocess.run(["git", "-c", "core.quotepath=off", *args], cwd=root, capture_output=True, text=True)


def lines(*args, root=ROOT):
    """The NUL-separated records a git command prints."""
    out = git(*args, root=root)
    if out.returncode:
        raise RuntimeError(f"git {args[0]} failed: {out.stderr.strip()}")
    return [x for x in out.stdout.split("\0") if x]


def load(root=ROOT):
    with open(os.path.join(root, LEDGER), encoding="utf-8") as f:
        return json.load(f)


def save(ledger, root=ROOT):
    with open(os.path.join(root, LEDGER), "w", encoding="utf-8") as f:
        json.dump(ledger, f, indent=2, ensure_ascii=False)
        f.write("\n")


def matcher(root=ROOT, ref=None):
    """(is this path protected?, the contract tests), as listed on disk or in a commit."""
    def read(rel):
        if ref:
            return "\0".join(lines("show", f"{ref}:{rel}", root=root))
        with open(os.path.join(root, rel), encoding="utf-8") as f:
            return f.read()
    cfg = json.loads(read(".claude/protected.json"))
    tests = [t.strip() for t in read(cfg["contractTestsFile"]).splitlines() if t.strip() and not t.startswith("#")]
    lowered, globs = {t.lower() for t in tests}, [g.lower() for g in cfg["globs"]]  # APFS ignores case

    def protected(rel):
        r = rel.lower()
        return r in lowered or any(fnmatch.fnmatch(r, g) for g in globs)
    return protected, tests


def tree(ref, root=ROOT):
    """path -> '<mode> <blob>' in a commit, or in the index for ref None."""
    if ref:
        rows = [(x.split("\t", 1)[1], x.split()) for x in lines("ls-tree", "-r", "-z", ref, root=root)]
        return {p: f"{f[0]} {f[2]}" for p, f in rows}
    return {x.split("\t", 1)[1]: " ".join(x.split()[:2]) for x in lines("ls-files", "-s", "-z", root=root)}


def disk(is_protected, root=ROOT):
    """The same for protected files on disk. Hashes every file: git's stat cache, skip-worktree and .gitignore can hide one."""
    found = {}
    others = [p for p in lines("ls-files", "-z", "--others", root=root)
              if not any(fnmatch.fnmatch(p.lower(), g) for g in LOCAL)]
    for rel in {*lines("ls-files", "-z", "--cached", root=root), *others}:
        path = os.path.join(root, rel)
        if is_protected(rel) and os.path.lexists(path) and (os.path.islink(path) or not os.path.isdir(path)):
            if os.path.islink(path):
                data, mode = os.readlink(path).encode(), "120000"
            else:
                with open(path, "rb") as f:
                    data = f.read()
                mode = "100755" if os.stat(path).st_mode & 0o100 else "100644"
            blob = b"blob %d\0" % len(data) + data  # what git hash-object hashes
            found[rel] = f"{mode} {hashlib.sha1(blob).hexdigest()}"
    return found


def expected(ledger):
    """path -> content id or None for deleted, the newest entry winning."""
    return {p: v for change in ledger["changes"] for p, v in change["files"].items()}


def open_paths(root=ROOT):
    return {p.lower() for p, v in expected(load(root)).items() if v == OPEN}


def compare_ref(root=ROOT):
    """The commit this change is measured against: CI names it, else where the branch left main."""
    for ref in (os.environ.get("CONTRACT_COMPARE"), "origin/main", "main"):
        out = git("merge-base", ref, "HEAD", root=root) if ref else None
        if out and out.returncode == 0:
            return out.stdout.strip()
    return None


def check(root=ROOT):
    """Returns (problems, changes this branch adds)."""
    ledger, (is_protected, tests), ref = load(root), matcher(root), compare_ref(root)
    if ref is None or git("merge-base", "--is-ancestor", ledger["base"], "HEAD", root=root).returncode:
        return ["the contract base or main is not in this clone: git fetch --unshallow origin main"], []
    want = {p: v for p, v in tree(ledger["base"], root).items() if is_protected(p)}
    want.update(expected(ledger))
    have = disk(is_protected, root)
    problems = []
    for rel in sorted((set(want) | set(have)) - {LEDGER}):
        if want.get(rel) == OPEN:
            problems.append(f"OPEN {rel}: finish the contract change with scripts/contract.py close")
        elif have.get(rel) != want.get(rel):
            problems.append(f"PROTECTED {rel} is not the recorded version: revert it, or, if the contract itself is "
                            "meant to change, declare it with scripts/contract.py open (never to make code pass)")
    if not all(c.get("why", "").strip() for c in ledger["changes"]):
        problems.append(f"{LEDGER}: a change gives no reason")
    old = git("show", f"{ref}:{LEDGER}", root=root)
    before = json.loads(old.stdout) if old.returncode == 0 else {"base": ledger["base"], "changes": []}
    n = len(before["changes"])
    if before["base"] != ledger["base"] or ledger["changes"][:n] != before["changes"]:
        problems.append(f"{LEDGER}: an entry or the base already on main was rewritten; only add entries")
    return problems, ledger["changes"][n:]


def unchanged(start, root=ROOT):
    """Protected paths, the ledger included, that differ from the start commit in HEAD, in the index or on disk."""
    is_protected, _ = matcher(root, start)
    want = {p: v for p, v in tree(start, root).items() if is_protected(p)}
    if not want:
        raise RuntimeError(f"{start} has no protected files: nothing was compared")
    differ = set()
    for have in (tree("HEAD", root), tree(None, root), disk(is_protected, root)):
        differ |= {p for p in set(want) | {p for p in have if is_protected(p)} if want.get(p) != have.get(p)}
    return sorted(differ)


def announce(changes):
    for c in changes:
        for rel in sorted(c["files"]):
            print(f"CONTRACT CHANGE {rel}: {c['why']}")
            if os.environ.get("GITHUB_ACTIONS") == "true":
                print(f"::warning file={rel},title=Contract change::{' '.join(c['why'].split())}")


def main(argv):
    if len(argv) > 3 and argv[:2] == ["open", "--why"] and argv[2].strip():
        is_protected, _ = matcher()
        for p in argv[3:]:
            if p == LEDGER or p != os.path.normpath(p) or not is_protected(p) or os.path.isdir(os.path.join(ROOT, p)):
                return f"{p} is not a protected file (name each file, relative to the repo root)"
        ledger = load()
        ledger["changes"].append({"date": datetime.date.today().isoformat(), "why": " ".join(argv[2].split()),
                                  "files": {p: OPEN for p in argv[3:]}})
        save(ledger)
        return None
    if argv == ["close"]:
        ledger, have = load(), disk(matcher()[0])
        for change in ledger["changes"]:
            change["files"] = {p: have.get(p) if v == OPEN else v for p, v in change["files"].items()}
        save(ledger)
        return None
    if argv == ["check"]:
        problems, added = check()
        announce(added)
        return "\n".join(problems) or None
    if len(argv) == 2 and argv[0] == "unchanged":
        return "\n".join(f"CHANGED {p}: an implementer may not change the contract" for p in unchanged(argv[1])) or None
    return __doc__


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
