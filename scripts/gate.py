#!/usr/bin/env python3
"""Progress-aware test gate (`make gate`, part of `make verify`).

Contract tests exist for every task before the task is implemented, so the raw suites fail until the plan is
finished. This gate runs every Go and Vitest suite and fails only when:

  * a test owned by a task that is checked off in docs/plan/implementation-plan.md fails, or
  * a test file or Go package is not owned by any task in docs/plan/tasks.json (unowned tests hide failures), or
  * a task's tests fail for a reason other than "not implemented" while its dependencies are all done
    (reported as a warning, because that task is the next one to work on).

It prints a per-task table. Tests of unchecked tasks may fail; that is the backlog.
"""
import json
import os
import re
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PLAN = os.path.join(ROOT, "docs", "plan", "implementation-plan.md")
TASKS = os.path.join(ROOT, "docs", "plan", "tasks.json")


def load_tasks():
    with open(TASKS, encoding="utf-8") as f:
        tasks = json.load(f)["tasks"]
    with open(PLAN, encoding="utf-8") as f:
        plan = f.read()
    done = set(re.findall(r"^- \[x\] \*\*([A-Z0-9-]+)\*\*", plan, re.M))
    declared = set(re.findall(r"^- \[[ x]\] \*\*([A-Z0-9-]+)\*\*", plan, re.M))
    ids = {t["id"] for t in tasks}
    if declared != ids:
        sys.exit(f"plan/tasks.json mismatch: only in plan {sorted(declared - ids)}, only in json {sorted(ids - declared)}")
    return tasks, done


def run_go():
    """Returns {package: (passed, failed, not_implemented_only)}."""
    proc = subprocess.run(
        ["go", "test", "-race", "-count=1", "-json", "./..."], cwd=ROOT, capture_output=True, text=True
    )
    pkgs = {}
    outputs = {}
    for line in proc.stdout.splitlines():
        try:
            ev = json.loads(line)
        except json.JSONDecodeError:
            continue
        pkg = ev.get("Package")
        if not pkg:
            continue
        p = pkgs.setdefault(pkg, {"pass": 0, "fail": 0, "other": False})
        if ev.get("Action") == "output":
            outputs.setdefault(pkg, []).append(ev.get("Output", ""))
        if ev.get("Test") and ev.get("Action") in ("pass", "fail"):
            p["pass" if ev["Action"] == "pass" else "fail"] += 1
        if not ev.get("Test") and ev.get("Action") == "fail" and p["fail"] == 0:
            p["fail"] += 1  # build failure or package-level failure
            p["other"] = True
    for pkg, p in pkgs.items():
        text = "".join(outputs.get(pkg, []))
        fails = text.count("--- FAIL")
        nimpl = text.count("not implemented")
        p["other"] = p["other"] or (fails > 0 and nimpl == 0) or "build failed" in text or "[setup failed]" in text
    if proc.returncode != 0 and not pkgs:
        sys.stderr.write(proc.stderr)
        sys.exit("go test produced no results")
    return pkgs


def run_vitest():
    """Returns {relative test file: (passed, failed, other_failure)}."""
    out = os.path.join(tempfile.mkdtemp(), "vitest.json")
    subprocess.run(
        ["npx", "vitest", "run", "--reporter=json", f"--outputFile={out}"],
        cwd=os.path.join(ROOT, "web"),
        capture_output=True,
        text=True,
        env={**os.environ, "FC_RUNS": os.environ.get("FC_RUNS", "200")},
    )
    with open(out, encoding="utf-8") as f:
        data = json.load(f)
    files = {}
    for suite in data.get("testResults", []):
        rel = os.path.relpath(suite["name"], os.path.join(ROOT, "web"))
        p = {"pass": 0, "fail": 0, "other": False}
        for a in suite.get("assertionResults", []):
            if a["status"] == "passed":
                p["pass"] += 1
            elif a["status"] == "failed":
                p["fail"] += 1
                msgs = " ".join(a.get("failureMessages", []))
                if "not implemented" not in msgs:
                    p["other"] = True
        if suite.get("status") == "failed" and not suite.get("assertionResults"):
            p["fail"] += 1
            p["other"] = True  # file failed to load
        files[rel] = p
    return files


def main():
    tasks, done = load_tasks()
    owner = {}
    for t in tasks:
        for pkg in t.get("tests", {}).get("go", []):
            owner[("go", pkg if pkg.startswith("beamapp") else "beamapp/" + pkg.lstrip("./"))] = t["id"]
        for f in t.get("tests", {}).get("web", []):
            owner[("web", f)] = t["id"]

    go = run_go()
    web = run_vitest()
    results = {("go", k): v for k, v in go.items()}
    results.update({("web", k): v for k, v in web.items()})

    problems = []
    per_task = {t["id"]: {"pass": 0, "fail": 0, "other": False} for t in tasks}
    for key, r in results.items():
        if r["pass"] == 0 and r["fail"] == 0:
            continue  # package without tests
        tid = owner.get(key)
        if tid is None:
            problems.append(f"UNOWNED {key[0]} {key[1]}: add it to a task in docs/plan/tasks.json")
            continue
        agg = per_task[tid]
        agg["pass"] += r["pass"]
        agg["fail"] += r["fail"]
        agg["other"] = agg["other"] or r["other"]

    deps = {t["id"]: t.get("deps", []) for t in tasks}
    warnings = []
    print(f"{'task':<22}{'status':<9}{'pass':>6}{'fail':>6}  note")
    for t in tasks:
        tid = t["id"]
        a = per_task[tid]
        status = "done" if tid in done else "pending"
        note = ""
        if tid in done and a["fail"]:
            problems.append(f"REGRESSION {tid}: {a['fail']} failing tests in a done task")
            note = "REGRESSION"
        elif tid not in done and a["fail"] == 0 and a["pass"]:
            note = "all green: tick it?"
        elif tid not in done and a["other"] and all(d in done for d in deps[tid]):
            warnings.append(f"{tid}: failures other than 'not implemented' (it is next in line; read them)")
            note = "real failures"
        print(f"{tid:<22}{status:<9}{a['pass']:>6}{a['fail']:>6}  {note}")

    for w in warnings:
        print("WARN", w)
    if problems:
        print("\n".join(problems))
        return 1
    print(f"gate: ok ({len(done)}/{len(tasks)} tasks done)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
