#!/usr/bin/env python3
"""Checks the contract ledger and the edit hook on a throwaway repository: python3 scripts/contract_test.py"""
import fnmatch
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

import contract

HERE = os.path.dirname(os.path.abspath(__file__))


class ContractTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root)
        os.environ.pop("CONTRACT_COMPARE", None)
        self.git("init", "-q", "-b", "main")
        os.mkdir(os.path.join(self.root, "scripts"))
        for name in ("contract.py", "guard-protected.py"):
            shutil.copy(os.path.join(HERE, name), os.path.join(self.root, "scripts", name))
        self.write(".claude/protected.json", json.dumps(
            {"globs": ["spec/*", ".claude/*"], "contractTestsFile": ".claude/contract-tests.txt"}))
        self.write(".claude/contract-tests.txt", "web/a.test.ts\n")
        self.write("web/a.test.ts", "expect(1)\n")
        self.write("spec/a b.md", "one\n")
        self.write("code.ts", "x\n")
        base = self.commit("base")
        self.write(contract.LEDGER, json.dumps({"base": base, "changes": []}))
        self.commit("ledger")
        self.git("checkout", "-q", "-b", "work")

    def git(self, *args):
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=self.root,
                              capture_output=True, text=True, check=True, env=env).stdout.strip()

    def commit(self, message):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)
        return self.git("rev-parse", "HEAD")

    def write(self, rel, text):
        path = os.path.join(self.root, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)

    def problems(self):
        return contract.check(self.root)[0]

    def cli(self, *args):
        return subprocess.run([sys.executable, "scripts/contract.py", *args], cwd=self.root, capture_output=True,
                              text=True)

    def hook(self, rel, tool="Edit", agent=None, command=""):
        data = {"tool_name": tool, "tool_input": {"command": command} if command else
                {"file_path": os.path.join(self.root, rel)}, "agent_type": agent}
        return subprocess.run([sys.executable, "scripts/guard-protected.py"], cwd=self.root, input=json.dumps(data),
                              capture_output=True, text=True).returncode

    def test_ordinary_code_is_free(self):
        self.write("code.ts", "y\n")
        self.write("web/new.test.ts", "expect(2)\n")
        self.assertEqual(self.problems(), [])
        self.assertEqual(self.hook("code.ts"), 0)

    def test_an_edit_in_passing_fails_committed_or_not(self):
        self.write("web/a.test.ts", "expect(0)\n")
        self.assertIn("web/a.test.ts", "".join(self.problems()))
        self.commit("sneaky")
        self.assertIn("web/a.test.ts", "".join(self.problems()))
        self.assertEqual(self.hook("web/a.test.ts"), 2)

    def test_delete_move_and_new_protected_files_fail(self):
        os.rename(os.path.join(self.root, "spec/a b.md"), os.path.join(self.root, "moved.md"))
        self.write("spec/new.md", "extra\n")
        self.commit("move")
        text = "".join(self.problems())
        self.assertIn("spec/a b.md", text)
        self.assertIn("spec/new.md", text)

    def test_a_declared_change_passes_until_the_next_edit(self):
        self.assertNotEqual(self.cli("open", "--why", " ", "spec/a b.md").returncode, 0)
        self.assertNotEqual(self.cli("open", "--why", "because", "code.ts").returncode, 0)
        self.assertEqual(self.cli("open", "--why", "ADR-1", "spec/a b.md").returncode, 0)
        self.assertEqual(self.hook("spec/a b.md"), 0)
        self.assertEqual(self.hook("web/a.test.ts"), 2)
        self.assertIn("OPEN", "".join(self.problems()))
        self.write("spec/a b.md", "two\n")
        self.assertEqual(self.cli("close").returncode, 0)
        self.commit("spec: two")
        problems, added = contract.check(self.root)
        self.assertEqual(problems, [])
        self.assertEqual([c["why"] for c in added], ["ADR-1"])
        self.assertEqual(self.hook("spec/a b.md"), 2)
        self.write("spec/a b.md", "three\n")
        self.assertIn("spec/a b.md", "".join(self.problems()))
        self.write("spec/a b.md", "one\n")  # back to the base is also a change once the ledger says "two"
        self.assertIn("spec/a b.md", "".join(self.problems()))

    def test_history_on_main_cannot_be_rewritten(self):
        self.cli("open", "--why", "ADR-1", "spec/a b.md")
        self.write("spec/a b.md", "two\n")
        self.cli("close")
        self.commit("spec: two")
        self.git("branch", "-f", "main")
        ledger = contract.load(self.root)
        self.write("spec/a b.md", "three\n")
        ledger["changes"][0]["files"]["spec/a b.md"] = contract.current_id("spec/a b.md", self.root)
        contract.save(ledger, self.root)
        self.assertIn("rewritten", "".join(self.problems()))
        head = self.commit("move the base")
        contract.save({"base": head, "changes": []}, self.root)
        self.assertIn("rewritten", "".join(self.problems()))

    def test_unchanged_catches_a_declared_change_too(self):
        start = self.commit("start") if self.git("status", "--porcelain") else self.git("rev-parse", "HEAD")
        self.write("code.ts", "y\n")
        self.commit("work")
        self.assertEqual(contract.unchanged(start, self.root), [])
        self.cli("open", "--why", "sounds fine", "web/a.test.ts")
        self.write("web/a.test.ts", "expect(0)\n")
        self.cli("close")
        self.write("spec/untracked.md", "x")
        self.assertEqual(contract.unchanged(start, self.root), [contract.LEDGER, "spec/untracked.md", "web/a.test.ts"])
        # Taking the test off the protected list does not hide it: the start commit's list counts.
        self.write(".claude/contract-tests.txt", "")
        self.assertIn("web/a.test.ts", contract.unchanged(start, self.root))

    def test_ordinary_pushes_match_no_deny_rule(self):
        settings = os.path.join(HERE, "..", ".claude", "settings.json")
        with open(settings, encoding="utf-8") as f:
            deny = [r[5:-1] for r in json.load(f)["permissions"]["deny"] if r.startswith("Bash(")]

        # In Claude Code a rule ending in ":*" is a prefix match, so "push origin :branch" cannot be denied here
        # without denying every push. These rules catch slips; the ruleset on GitHub is the control.
        def denied(command):
            return any(fnmatch.fnmatchcase(command, r.replace(":*", "*") if r.endswith(":*") else r) for r in deny)

        for ok in ("git push", "git push origin main", "git push -u origin feat/x-f", "git push origin HEAD:main",
                   "git push -u origin fix/a-d", "git push --follow-tags", "git push origin v1.0.2", "git tag v1.0.2",
                   "git -C web push origin main", "gh pr merge 1 --squash", "make deploy"):
            self.assertFalse(denied(ok), ok)
        for bad in ("git push --force", "git push -f", "git push -uf origin x", "git push origin main -f",
                    "git push origin +main", "git push -d origin x", "git push --prune origin",
                    "git push --mirror", "git push origin --delete x", "git push --force-with-lease origin x",
                    "git -C . push -f", "git -C . push origin main --force"):
            self.assertTrue(denied(bad), bad)

    def test_the_hook_holds_the_implementer_and_fails_closed(self):
        self.cli("open", "--why", "ADR-1", "spec/a b.md")
        self.assertEqual(self.hook("spec/a b.md", agent="implementer"), 2)
        self.assertEqual(self.hook("", "Bash", "implementer", "python3 scripts/contract.py open --why x spec/a"), 2)
        self.assertEqual(self.hook("", "Bash", "implementer", "make verify && git push origin work"), 0)
        self.assertEqual(self.hook(contract.LEDGER), 2)
        self.write(contract.LEDGER, "not json")
        self.assertEqual(self.hook("code.ts"), 2)


if __name__ == "__main__":
    unittest.main()
