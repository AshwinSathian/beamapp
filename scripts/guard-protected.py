#!/usr/bin/env python3
"""PreToolUse hook: blocks edits to the specification and to existing contract tests.

Implementers may ADD new test files and new code. They may not modify what defines correctness:
specs, ADRs, params, test vectors, the vector generator, or any test file listed in .claude/contract-tests.txt.
A blocked edit exits 2; Claude Code shows stderr to the agent, which must stop and raise the issue.

The owner (or the planning model) unlocks a path by setting BEAMAPP_ALLOW_SPEC_EDIT=1 for that session.
"""
import fnmatch
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

PROTECTED_GLOBS = [
    "docs/spec/*",
    "docs/adr/*",
    "docs/design/*",
    "design/tokens/*",
    "spec/params.json",
    "spec/emoji.json",
    "spec/emoji-names.json",
    "testdata/vectors/*",
    "tools/vectors/*",
    "CLAUDE.md",
    ".claude/settings.json",
    ".claude/contract-tests.txt",
    "scripts/guard-protected.py",
]


def contract_tests():
    path = os.path.join(ROOT, ".claude", "contract-tests.txt")
    try:
        with open(path, encoding="utf-8") as f:
            return {l.strip() for l in f if l.strip() and not l.startswith("#")}
    except FileNotFoundError:
        return set()


def main():
    if os.environ.get("BEAMAPP_ALLOW_SPEC_EDIT") == "1":
        return 0
    try:
        data = json.load(sys.stdin)
    except json.JSONDecodeError:
        return 0
    tool_input = data.get("tool_input") or {}
    target = tool_input.get("file_path") or tool_input.get("notebook_path")
    if not target:
        return 0
    rel = os.path.relpath(os.path.abspath(target), ROOT)
    if rel.startswith(".."):
        return 0
    blocked = any(fnmatch.fnmatch(rel, g) for g in PROTECTED_GLOBS) or rel in contract_tests()
    if blocked:
        sys.stderr.write(
            f"BLOCKED: {rel} is part of the specification or an existing contract test.\n"
            "Do not change it to make code pass. If you believe it is wrong, stop and report the exact problem\n"
            "and your proposed change to the owner. New test files are allowed; existing ones are not editable.\n"
        )
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
