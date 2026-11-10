#!/usr/bin/env python3
"""PreToolUse hook: blocks Edit/Write on the specification, the harness and existing contract tests.

Implementers may ADD new test files and new code. They may not modify what defines correctness. The list lives
in .claude/protected.json plus .claude/contract-tests.txt. A blocked edit exits 2; Claude Code shows stderr to the
agent, which must stop and raise the issue. This hook is the first line; scripts/gate.py catches edits made any
other way (shell redirection, sed) by diffing against the contract-baseline git tag.

Fails closed: unreadable input or config blocks the edit. The owner unlocks a session with
BEAMAPP_ALLOW_SPEC_EDIT=1.
"""
import fnmatch
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def block(msg):
    sys.stderr.write(msg + "\n")
    return 2


def load_protection():
    with open(os.path.join(ROOT, ".claude", "protected.json"), encoding="utf-8") as f:
        cfg = json.load(f)
    globs = [g.lower() for g in cfg["globs"]]
    tests = set()
    path = os.path.join(ROOT, cfg["contractTestsFile"])
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            tests = {l.strip().lower() for l in f if l.strip() and not l.startswith("#")}
    return globs, tests


def is_protected(rel, globs, tests):
    r = rel.lower()  # APFS and NTFS are case-insensitive
    return r in tests or any(fnmatch.fnmatch(r, g) for g in globs)


def main():
    if os.environ.get("BEAMAPP_ALLOW_SPEC_EDIT") == "1":
        return 0
    try:
        data = json.load(sys.stdin)
        globs, tests = load_protection()
    except Exception as e:  # fail closed
        return block(f"BLOCKED: guard could not read its input or config ({e}).")
    tool_input = data.get("tool_input") or {}
    target = tool_input.get("file_path") or tool_input.get("notebook_path")
    if not target:
        return 0
    rel = os.path.relpath(os.path.realpath(os.path.abspath(target)), os.path.realpath(ROOT))
    if rel.startswith(".."):
        return 0
    if is_protected(rel, globs, tests):
        return block(
            f"BLOCKED: {rel} is part of the specification, the harness, or an existing contract test.\n"
            "Do not change it to make code pass. If you believe it is wrong, stop and report the file, the line,\n"
            "what is wrong and your proposed change to the owner. New test files are allowed; add them to your\n"
            "task's tests in docs/plan/tasks.json."
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
