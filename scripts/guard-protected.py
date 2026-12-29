#!/usr/bin/env python3
"""PreToolUse hook: blocks Edit/Write on the specification, the harness and existing contract tests.

Implementers may ADD new test files and new code. They may not modify what defines correctness. The list lives
in .claude/protected.json plus .claude/contract-tests.txt. A blocked edit exits 2; Claude Code shows stderr to the
agent, which must stop and raise the issue. This hook is the first line; scripts/gate.py catches edits made any
other way (shell redirection, sed) by comparing with the contract ledger.

A deliberate contract change is declared first, with its reason: scripts/contract.py open. This hook then lets the
named files through until scripts/contract.py close. The implementer agent may not declare one; matching its commands
catches slips only, and scripts/contract.py unchanged is the check that counts. The gate does not compare
.claude/settings.local.json (it is personal and untracked); only this hook guards it.

Fails closed: unreadable input or config blocks the edit.
"""
import sys

sys.path.append(sys.path.pop(0))  # this folder last, so a json.py planted here cannot replace the real one
sys.dont_write_bytecode = True  # a scripts/__pycache__ would be an unrecorded file in a protected folder
import json
import os
import re

import contract

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def block(msg):
    sys.stderr.write(msg + "\n")
    return 2


def main():
    try:
        data = json.load(sys.stdin)
        is_protected, _ = contract.matcher()
        opened = contract.open_paths()
    except Exception as e:  # fail closed
        return block(f"BLOCKED: guard could not read its input or config ({e}).")
    tool_input = data.get("tool_input") or {}
    implementer = data.get("agent_type") == "implementer"
    if data.get("tool_name") == "Bash":  # only wired up for the implementer (.claude/agents/implementer.md)
        if implementer and re.search(r"contract(\.py|-changes)|\.claude/settings", tool_input.get("command") or "", re.I):
            return block("BLOCKED: an implementer may not change the contract its code is tested against. Report it.")
        return 0
    target = tool_input.get("file_path") or tool_input.get("notebook_path")
    if not target:
        return 0
    rel = os.path.relpath(os.path.realpath(os.path.abspath(target)), os.path.realpath(ROOT))
    if rel.startswith(".."):
        return 0
    if rel.lower() == contract.LEDGER or (is_protected(rel) and (implementer or rel.lower() not in opened)):
        return block(
            f"BLOCKED: {rel} is part of the specification, the harness, or an existing contract test.\n"
            "Do not change it to make code pass. New test files are allowed; add them to your task's tests in\n"
            "docs/plan/tasks.json. An implementer who believes it is wrong reports the file, the line and the fix.\n"
            "A session that means to change the contract itself declares it first, with the reason:\n"
            f"  python3 scripts/contract.py open --why \"...\" {rel}"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
