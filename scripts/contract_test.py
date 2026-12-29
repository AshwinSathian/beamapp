#!/usr/bin/env python3
"""Checks the contract ledger and the edit hook on a throwaway repository: python3 scripts/contract_test.py"""
import sys

sys.dont_write_bytecode = True
import fnmatch
import json
import os
import shutil
import subprocess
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
        ledger["changes"][0]["files"]["spec/a b.md"] = contract.disk(contract.matcher(self.root)[0], self.root)["spec/a b.md"]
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

    def test_unchanged_sees_what_the_working_tree_hides(self):
        start = self.git("rev-parse", "HEAD")
        self.write("web/a.test.ts", "expect(0)\n")
        self.git("add", "-A")
        self.write("web/a.test.ts", "expect(1)\n")  # staged, then put back on disk
        self.assertEqual(contract.unchanged(start, self.root), ["web/a.test.ts"])
        self.git("commit", "-q", "-m", "committed, then put back on disk")
        self.assertEqual(contract.unchanged(start, self.root), ["web/a.test.ts"])
        self.git("reset", "-q", "--hard", start)
        for flag in ("--skip-worktree", "--assume-unchanged"):
            self.git("update-index", flag, "web/a.test.ts")
            self.write("web/a.test.ts", "expect(0)\n")
            self.assertEqual(contract.unchanged(start, self.root), ["web/a.test.ts"], flag)
            self.assertIn("web/a.test.ts", "".join(self.problems()), flag)

    def test_ignored_files_in_protected_places_are_seen_and_not_imported(self):
        start = self.git("rev-parse", "HEAD")
        self.write(".git/info/exclude", "json.py\nx.md\nsettings.local.json\n")
        self.write("spec/x.md", "hidden\n")
        self.write(".claude/settings.local.json", "{}")  # personal, not contract
        self.assertEqual(contract.unchanged(start, self.root), ["spec/x.md"])
        self.assertIn("spec/x.md", "".join(self.problems()))
        self.write("scripts/json.py", "raise SystemExit('planted')\n")
        self.assertEqual(self.hook("code.ts"), 0)
        self.assertNotIn("planted", self.cli("check").stderr)
        piped = subprocess.run([sys.executable, "-I", "-", "unchanged", start], cwd=self.root, capture_output=True,
                               text=True, input=self.git("show", f"{start}:scripts/contract.py") + "\n")
        self.assertIn("CHANGED spec/x.md", piped.stderr)

    def test_an_empty_comparison_is_not_a_pass(self):
        start = self.git("rev-parse", "HEAD")
        self.write("web/a.test.ts", "expect(0)\n")
        source = self.git("show", f"{start}:scripts/contract.py") + "\n"

        def piped(cwd, ref):
            return subprocess.run([sys.executable, "-I", "-", "unchanged", ref], cwd=cwd, capture_output=True,
                                  text=True, input=source)
        self.assertIn("CHANGED web/a.test.ts", piped(os.path.join(self.root, "web"), start).stderr)
        with tempfile.TemporaryDirectory() as outside:
            self.assertNotEqual(piped(outside, start).returncode, 0)
        self.write("web/a.test.ts", "expect(1)\n")
        self.assertEqual(piped(self.root, start).returncode, 0)
        self.git("rm", "-q", "-r", ".claude", "spec", "web")
        self.git("commit", "-q", "-m", "nothing protected")
        self.assertNotEqual(piped(self.root, "HEAD").returncode, 0)

    def test_ordinary_pushes_match_no_deny_rule(self):
        settings = os.path.join(HERE, "..", ".claude", "settings.json")
        with open(settings, encoding="utf-8") as f:
            deny = [r[5:-1] for r in json.load(f)["permissions"]["deny"] if r.startswith("Bash(")]

        # In Claude Code a rule ending in ":*" is a prefix match, so "push origin :<any branch>" cannot be denied here
        # without denying every push; only main is named. These rules catch slips; the ruleset on GitHub is the control.
        def denied(command):
            return any(fnmatch.fnmatchcase(command, r.replace(":*", "*") if r.endswith(":*") else r) for r in deny)

        for ok in ("git push", "git push origin main", "git push -u origin feat/x-f", "git push origin HEAD:main", "git push origin fix/a:main", "git -C . push origin HEAD:refs/heads/main",
                   "git push -u origin fix/a-d", "git push --follow-tags", "git push origin v1.0.2", "git tag v1.0.2",
                   "git -C web push origin main", "gh pr merge 1 --squash", "make deploy"):
            self.assertFalse(denied(ok), ok)
        for bad in ("git push --force", "git push -f", "git push -uf origin x", "git push origin main -f",
                    "git push origin +main", "git push origin :main", "git -C . push origin :refs/heads/main", "git push -d origin x", "git push --prune origin",
                    "git push --mirror", "git push origin --delete x", "git push --force-with-lease origin x",
                    "git -C . push -f", "git -C . push origin main --force"):
            self.assertTrue(denied(bad), bad)

    def test_the_hook_holds_the_implementer_and_fails_closed(self):
        self.cli("open", "--why", "ADR-1", "spec/a b.md")
        self.assertEqual(self.hook("spec/a b.md", agent="implementer"), 2)
        self.assertEqual(self.hook("", "Bash", "implementer", "python3 scripts/contract.py open --why x spec/a"), 2)
        self.assertEqual(self.hook("", "Bash", "implementer", "echo {} > .claude/settings.local.json"), 2)
        # This Mac's disk ignores case, so these reach the same files.
        self.assertEqual(self.hook("", "Bash", "implementer", "python3 scripts/Contract.py open --why x spec/a"), 2)
        self.assertEqual(self.hook("", "Bash", "implementer", "echo {} > .Claude/Settings.json"), 2)
        self.assertEqual(self.hook("", "Bash", "implementer", "grep -n settings web/src/ui/settings.ts"), 0)
        self.assertEqual(self.hook("", "Bash", "implementer", "make verify && git push origin work"), 0)
        self.assertEqual(self.hook(contract.LEDGER), 2)
        self.assertEqual(self.hook(".claude/settings.local.json"), 2)  # it can widen the session's own permissions
        self.write(contract.LEDGER, "not json")
        self.assertEqual(self.hook("code.ts"), 2)


if __name__ == "__main__":
    unittest.main()
