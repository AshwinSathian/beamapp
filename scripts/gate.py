#!/usr/bin/env python3
"""Progress-aware test gate (`make gate`, part of `make verify`).

Contract tests exist for every task before the task is implemented, so the raw suites fail until the plan is
finished. This gate runs every Go and Vitest suite and fails when:

  * a protected path (.claude/protected.json, .claude/contract-tests.txt) differs from the contract-baseline
    git tag, or a new file appeared under a protected glob (unless BEAMAPP_ALLOW_SPEC_EDIT=1);
  * a (task, test) pair recorded in docs/plan/tasks-baseline.json is missing from docs/plan/tasks.json;
  * a contract test file listed in .claude/contract-tests.txt is missing;
  * a test owned by a done task fails, is skipped, or a done task's owned tests report zero passes;
  * a done task has a dependency that is not done;
  * a test file or Go package with tests is not owned by any task.

Tests of unchecked tasks may fail; that is the backlog. A warning names the next task whose failures are not
"not implemented".
"""
import fnmatch
import json
import os
import re
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PLAN = os.path.join(ROOT, "docs", "plan", "implementation-plan.md")
TASKS = os.path.join(ROOT, "docs", "plan", "tasks.json")
BASELINE = os.path.join(ROOT, "docs", "plan", "tasks-baseline.json")
TAG = "contract-baseline"
DONE_RE = re.compile(r"^- \[[xX]\] \*\*([A-Z0-9-]+)\*\*", re.M)
ANY_RE = re.compile(r"^- \[[ xX]\] \*\*([A-Z0-9-]+)\*\*", re.M)


def git(*args):
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True)


def protected_matcher():
    with open(os.path.join(ROOT, ".claude", "protected.json"), encoding="utf-8") as f:
        cfg = json.load(f)
    globs = [g.lower() for g in cfg["globs"]]
    with open(os.path.join(ROOT, cfg["contractTestsFile"]), encoding="utf-8") as f:
        tests = [l.strip() for l in f if l.strip() and not l.startswith("#")]
    lowered = {t.lower() for t in tests}
    return (lambda rel: rel.lower() in lowered or any(fnmatch.fnmatch(rel.lower(), g) for g in globs)), tests


def check_protection(problems):
    is_protected, tests = protected_matcher()
    for t in tests:
        if not os.path.exists(os.path.join(ROOT, t)):
            problems.append(f"MISSING contract test {t}")
    if os.environ.get("BEAMAPP_ALLOW_SPEC_EDIT") == "1":
        print(f"WARN protection check OFF (BEAMAPP_ALLOW_SPEC_EDIT=1): protected paths are not compared with {TAG}")
        return
    if git("rev-parse", "-q", "--verify", f"refs/tags/{TAG}").returncode != 0:
        problems.append(f"no '{TAG}' git tag: the owner creates it at handoff (git tag {TAG})")
        return
    changed = git("diff", "--name-only", TAG, "--").stdout.split()
    untracked = git("ls-files", "--others", "--exclude-standard").stdout.split()
    for rel in sorted(set(changed + untracked)):
        if is_protected(rel):
            problems.append(f"PROTECTED {rel} changed since {TAG}: revert it, or get the owner to approve and retag")


def load_tasks(problems):
    with open(TASKS, encoding="utf-8") as f:
        tasks = json.load(f)["tasks"]
    with open(PLAN, encoding="utf-8") as f:
        plan = f.read()
    ids = {t["id"] for t in tasks}
    done = set(DONE_RE.findall(plan))
    # A task done in the plan at the contract-baseline tag stays done: unticking it cannot hide its failures.
    base_plan = git("show", f"{TAG}:docs/plan/implementation-plan.md")
    if base_plan.returncode == 0:
        unticked = (set(DONE_RE.findall(base_plan.stdout)) & ids) - done
        for tid in sorted(unticked):
            problems.append(f"UNTICKED {tid} was done at {TAG}: tick it again (its tests must pass)")
        done |= unticked
    declared = set(ANY_RE.findall(plan))
    if declared != ids:
        problems.append(f"plan/tasks.json mismatch: plan-only {sorted(declared - ids)}, json-only {sorted(ids - declared)}")
    if os.path.exists(BASELINE):
        with open(BASELINE, encoding="utf-8") as f:
            base = json.load(f)
        current = {t["id"]: t.get("tests", {}) for t in tasks}
        for tid, kinds in base.items():
            for kind, paths in kinds.items():
                for p in paths:
                    if p not in current.get(tid, {}).get(kind, []):
                        problems.append(f"BASELINE {tid} no longer owns {kind} test {p}")
    return tasks, done


def run_go():
    proc = subprocess.run(["go", "test", "-race", "-count=1", "-json", "./..."], cwd=ROOT, capture_output=True, text=True)
    pkgs, outputs = {}, {}
    for line in proc.stdout.splitlines():
        try:
            ev = json.loads(line)
        except json.JSONDecodeError:
            continue
        pkg = ev.get("Package")
        if not pkg:
            continue
        p = pkgs.setdefault(pkg, {"pass": 0, "fail": 0, "skip": 0, "other": False})
        act = ev.get("Action")
        if act == "output":
            outputs.setdefault(pkg, []).append(ev.get("Output", ""))
        if ev.get("Test") and act in ("pass", "fail", "skip"):
            p[act] += 1
        if not ev.get("Test") and act == "fail" and p["fail"] == 0:
            p["fail"] += 1
            p["other"] = True
    for pkg, p in pkgs.items():
        text = "".join(outputs.get(pkg, []))
        p["other"] = p["other"] or (text.count("--- FAIL") > 0 and "not implemented" not in text) \
            or "build failed" in text or "[setup failed]" in text
    if proc.returncode != 0 and not pkgs:
        sys.stderr.write(proc.stderr)
        sys.exit("go test produced no results")
    return pkgs


def run_vitest(problems):
    out = os.path.join(tempfile.mkdtemp(), "vitest.json")
    proc = subprocess.run(
        ["npx", "vitest", "run", "--reporter=json", f"--outputFile={out}"],
        cwd=os.path.join(ROOT, "web"), capture_output=True, text=True,
        env={**os.environ, "FC_RUNS": os.environ.get("FC_RUNS", "200")},
    )
    if not os.path.exists(out):
        sys.stderr.write(proc.stdout[-4000:] + proc.stderr[-4000:])
        sys.exit("vitest produced no results")
    with open(out, encoding="utf-8") as f:
        data = json.load(f)
    files = {}
    for suite in data.get("testResults", []):
        rel = os.path.relpath(suite["name"], os.path.join(ROOT, "web"))
        p = {"pass": 0, "fail": 0, "skip": 0, "other": False}
        for a in suite.get("assertionResults", []):
            st = a["status"]
            if st == "passed":
                p["pass"] += 1
            elif st == "failed":
                p["fail"] += 1
                if "not implemented" not in " ".join(a.get("failureMessages", [])):
                    p["other"] = True
            else:  # skipped, pending, todo, disabled
                p["skip"] += 1
        if suite.get("status") == "failed" and not suite.get("assertionResults"):
            p["fail"] += 1
            p["other"] = True
        files[rel] = p
    # Backlog failures make Vitest exit non-zero; an exit with no failing test is a crash or an unhandled error.
    if proc.returncode != 0 and not any(p["fail"] for p in files.values()):
        problems.append(f"VITEST exited {proc.returncode} with no failing test: an unhandled error or a crash (run npx vitest run in web/)")
    return files


def main():
    problems = []
    check_protection(problems)
    tasks, done = load_tasks(problems)
    owner = {}
    for t in tasks:
        for pkg in t.get("tests", {}).get("go", []):
            owner[("go", pkg)] = t["id"]
        for f in t.get("tests", {}).get("web", []):
            owner[("web", f)] = t["id"]

    results = {("go", k): v for k, v in run_go().items()}
    results.update({("web", k): v for k, v in run_vitest(problems).items()})

    per_task = {t["id"]: {"pass": 0, "fail": 0, "skip": 0, "other": False, "owned": 0} for t in tasks}
    for key, r in results.items():
        if r["pass"] == 0 and r["fail"] == 0 and r["skip"] == 0:
            continue  # package without tests
        tid = owner.get(key)
        if tid is None:
            problems.append(f"UNOWNED {key[0]} {key[1]}: add it to its task in docs/plan/tasks.json")
            continue
        a = per_task[tid]
        for k in ("pass", "fail", "skip"):
            a[k] += r[k]
        a["other"] = a["other"] or r["other"]
        a["owned"] += 1

    deps = {t["id"]: t.get("deps", []) for t in tasks}
    manual = {t["id"] for t in tasks if t.get("manual")}
    warnings = []
    print(f"{'task':<22}{'status':<9}{'pass':>6}{'fail':>6}{'skip':>6}  note")
    for t in tasks:
        tid, a = t["id"], per_task[t["id"]]
        status = "done" if tid in done else "pending"
        note = "manual" if tid in manual else ""
        if tid in done:
            undone = [d for d in deps[tid] if d not in done]
            if undone:
                problems.append(f"ORDER {tid} is done but depends on unfinished {undone}")
            if a["fail"]:
                problems.append(f"REGRESSION {tid}: {a['fail']} failing tests")
                note = "REGRESSION"
            if a["skip"]:
                problems.append(f"SKIPPED {tid}: {a['skip']} skipped tests in a done task")
            if tid not in manual and a["pass"] == 0:
                problems.append(f"EMPTY {tid}: done but no passing tests")
        elif a["fail"] == 0 and a["pass"] and tid not in manual:
            note = "all green: tick it?"
        elif a["other"] and all(d in done for d in deps[tid]):
            warnings.append(f"{tid}: failures other than 'not implemented' (next in line; read them)")
            note = "real failures"
        print(f"{tid:<22}{status:<9}{a['pass']:>6}{a['fail']:>6}{a['skip']:>6}  {note}")

    for w in warnings:
        print("WARN", w)
    if problems:
        print("\n".join(problems))
        return 1
    print(f"gate: ok ({len(done)}/{len(tasks)} tasks done)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
