#!/usr/bin/env python3
"""The contract ledger: how a protected file changes on purpose.

.claude/contract-changes.json names the commit whose protected files are the contract ("base") and lists every
reviewed change since: the date, why, and the exact content each file must now have. scripts/gate.py fails when a
protected file differs from the ledger, so an edit made in passing is red. A deliberate change is two commands:

    python3 scripts/contract.py open --why "ADR-0014 raises the slot limit" spec/params.json docs/spec/server.md
    ... edit those files (scripts/guard-protected.py lets the Edit tool touch open paths only) ...
    python3 scripts/contract.py close

After an implementer agent returns, the session that started it runs

    git diff --exit-code <start commit> -- scripts .claude && python3 -I scripts/contract.py unchanged <start commit>

which fails if the agent changed any protected file or the ledger, declared or not.

What this stops: a contract edit that nobody notices or explains. What it does not stop: a session that declares a
bad change with a plausible reason. That is for the reviewer, who sees every entry in the diff and as a warning in CI.

`close` records the content. Any later edit is red again until it is opened with its own reason. Entries are only
ever added: the gate fails if one that is already on main was changed or removed, and prints each new one.
"""
import datetime
import fnmatch
import hashlib
import json
import os
import stat
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LEDGER = ".claude/contract-changes.json"
OPEN = "open"


def git(*args, root=ROOT):
    # core.quotepath off: a non-ASCII path must come back as it is spelled on disk.
    return subprocess.run(["git", "-c", "core.quotepath=off", *args], cwd=root, capture_output=True, text=True)


def git_ok(*args, root=ROOT):
    out = git(*args, root=root)
    if out.returncode:
        raise RuntimeError(f"git {args[0]} failed: {out.stderr.strip()}")
    return out.stdout


def load(root=ROOT):
    with open(os.path.join(root, LEDGER), encoding="utf-8") as f:
        return json.load(f)


def save(ledger, root=ROOT):
    with open(os.path.join(root, LEDGER), "w", encoding="utf-8") as f:
        json.dump(ledger, f, indent=2, ensure_ascii=False)
        f.write("\n")


def matcher(root=ROOT):
    with open(os.path.join(root, ".claude", "protected.json"), encoding="utf-8") as f:
        cfg = json.load(f)
    globs = [g.lower() for g in cfg["globs"]]
    with open(os.path.join(root, cfg["contractTestsFile"]), encoding="utf-8") as f:
        tests = [l.strip() for l in f if l.strip() and not l.startswith("#")]
    lowered = {t.lower() for t in tests}  # APFS and NTFS are case-insensitive
    return (lambda rel: rel.lower() in lowered or any(fnmatch.fnmatch(rel.lower(), g) for g in globs)), tests


def expected(ledger):
    """path -> content id, the newest entry winning."""
    files = {}
    for change in ledger["changes"]:
        files.update(change["files"])
    return files


def open_paths(root=ROOT):
    return {p.lower() for p, v in expected(load(root)).items() if v == OPEN}


def current_id(rel, root=ROOT):
    """'<git mode> <git blob sha1>' of the file on disk, or None when it does not exist."""
    path = os.path.join(root, rel)
    try:
        mode = os.lstat(path).st_mode
    except FileNotFoundError:
        return None
    if stat.S_ISLNK(mode):
        data, kind = os.readlink(path).encode(), "120000"
    else:
        with open(path, "rb") as f:
            data = f.read()
        kind = "100755" if mode & 0o100 else "100644"
    blob = b"blob %d\0" % len(data) + data  # what git hash-object hashes
    return f"{kind} {hashlib.sha1(blob).hexdigest()}"


def base_id(base, rel, root=ROOT):
    out = git_ok("ls-tree", base, "--", rel, root=root).split()
    return f"{out[0]} {out[2]}" if out else None


def compare_ref(root=ROOT):
    """The commit this change is measured against: CI names it, else where the branch left main."""
    for ref in (os.environ.get("CONTRACT_COMPARE"), "origin/main", "main"):
        if ref and git("rev-parse", "-q", "--verify", f"{ref}^{{commit}}", root=root).returncode == 0:
            out = git("merge-base", ref, "HEAD", root=root)
            if out.returncode == 0:
                return out.stdout.strip()
    return None


def check(root=ROOT):
    """Returns (problems, changes this branch adds)."""
    problems = []
    ledger = load(root)
    base = ledger["base"]
    if git("merge-base", "--is-ancestor", base, "HEAD", root=root).returncode != 0:
        return [f"{LEDGER}: base {base} is not in this history (a shallow clone? run git fetch --unshallow)"], []
    is_protected, tests = matcher(root)
    # -z: file names may hold spaces. --no-renames: a moved contract test must show its old path too.
    changed = git_ok("diff", "-z", "--no-renames", "--name-only", base, "--", root=root).split("\0")
    changed += git_ok("ls-files", "-z", "--others", "--exclude-standard", root=root).split("\0")
    want = expected(ledger)
    for rel in sorted({p for p in changed if p and is_protected(p)} | set(want) | set(tests)):
        if rel == LEDGER:
            continue
        expect = want[rel] if rel in want else base_id(base, rel, root)
        if expect == OPEN:
            problems.append(f"OPEN {rel}: a contract change is in progress; finish it with scripts/contract.py close")
        elif current_id(rel, root) != expect:
            problems.append(f"PROTECTED {rel} is not the reviewed version: revert it, or, if the contract itself is "
                            "meant to change, declare it with scripts/contract.py open (never to make code pass)")
    for change in ledger["changes"]:
        if not change.get("why", "").strip():
            problems.append(f"{LEDGER}: a change of {sorted(change['files'])} gives no reason")

    added = ledger["changes"]
    ref = compare_ref(root)
    if ref is None:
        problems.append("no main branch to compare the contract ledger with (git fetch origin main)")
    else:
        old = git("show", f"{ref}:{LEDGER}", root=root)
        if old.returncode == 0:
            before = json.loads(old.stdout)
            n = len(before["changes"])
            if before["base"] != base or ledger["changes"][:n] != before["changes"]:
                problems.append(f"{LEDGER}: an entry or the base already on main was rewritten; only add entries")
            added = ledger["changes"][n:]
    return problems, added


def unchanged(start, root=ROOT):
    """Protected files and the ledger that differ from the start commit, by its own list of what is protected."""
    listed = json.loads(git_ok("show", f"{start}:.claude/protected.json", root=root))
    tests = git_ok("show", f"{start}:{listed['contractTestsFile']}", root=root).lower().split()
    globs = [g.lower() for g in listed["globs"]]
    changed = git_ok("diff", "-z", "--no-renames", "--name-only", start, "--", root=root).split("\0")
    changed += git_ok("ls-files", "-z", "--others", "--exclude-standard", root=root).split("\0")
    return sorted({p for p in changed if p and (p.lower() in tests or any(fnmatch.fnmatch(p.lower(), g) for g in globs))})


def announce(changes):
    for c in changes:
        for rel in sorted(c["files"]):
            print(f"CONTRACT CHANGE {rel}: {c['why']}")
            if os.environ.get("GITHUB_ACTIONS") == "true":
                print(f"::warning file={rel},title=Contract change::{' '.join(c['why'].split())}")


def cmd_open(args, root=ROOT):
    if len(args) < 3 or args[0] != "--why" or not args[1].strip():
        return "usage: contract.py open --why \"<reason, with the ADR or issue>\" <path>..."
    is_protected, _ = matcher(root)
    paths = [os.path.normpath(p) for p in args[2:]]
    for p in paths:
        if p == LEDGER or not is_protected(p) or os.path.isdir(os.path.join(root, p)):
            return f"{p} is not a protected file (name each file, relative to the repo root)"
    ledger = load(root)
    today = datetime.date.today().isoformat()
    ledger["changes"].append({"date": today, "why": " ".join(args[1].split()), "files": {p: OPEN for p in paths}})
    save(ledger, root)
    print("open for editing: " + ", ".join(paths) + "\nthen: python3 scripts/contract.py close")


def cmd_close(root=ROOT):
    ledger = load(root)
    closed = []
    for change in ledger["changes"]:
        for rel, value in change["files"].items():
            if value == OPEN:
                change["files"][rel] = current_id(rel, root)
                closed.append(rel)
    if not closed:
        return "nothing is open"
    save(ledger, root)
    print("recorded: " + ", ".join(closed) + f"\ncommit {LEDGER} with them, and say why in the pull request")


def main(argv):
    if argv[:1] == ["open"]:
        err = cmd_open(argv[1:])
    elif argv == ["close"]:
        err = cmd_close()
    elif argv == ["check"]:
        problems, added = check()
        announce(added)
        err = "\n".join(problems) or None
        if not err:
            print("contract: ok")
    elif len(argv) == 2 and argv[0] == "unchanged":
        err = "\n".join(f"CHANGED {p}: an implementer may not change the contract" for p in unchanged(argv[1])) or None
    else:
        err = __doc__
    if err:
        print(err, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
