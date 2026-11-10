#!/usr/bin/env python3
"""Lint: docs/plan/tasks.json and the plan's task checkboxes list the same ids; deps exist and are acyclic;
every test path named in tasks.json exists."""
import json, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
tasks = json.load(open(os.path.join(ROOT, "docs/plan/tasks.json")))["tasks"]
plan = open(os.path.join(ROOT, "docs/plan/implementation-plan.md"), encoding="utf-8").read()
ids = [t["id"] for t in tasks]
errors = []
if len(ids) != len(set(ids)):
    errors.append("duplicate task ids in tasks.json")
declared = re.findall(r"^- \[[ xX]\] \*\*([A-Z0-9-]+)\*\*", plan, re.M)
if sorted(declared) != sorted(ids):
    errors.append(f"plan vs tasks.json: plan-only {sorted(set(declared)-set(ids))}, json-only {sorted(set(ids)-set(declared))}")
deps = {t["id"]: t.get("deps", []) for t in tasks}
for tid, ds in deps.items():
    for d in ds:
        if d not in deps:
            errors.append(f"{tid} depends on unknown {d}")
seen, stack = set(), set()
def visit(n):
    if n in stack:
        errors.append(f"dependency cycle through {n}")
        return
    if n in seen:
        return
    stack.add(n)
    for d in deps.get(n, []):
        visit(d)
    stack.discard(n)
    seen.add(n)
for n in deps:
    visit(n)
for t in tasks:
    tests = t.get("tests", {})
    if not (tests.get("go") or tests.get("web")) and not t.get("manual"):
        errors.append(f"{t['id']}: owns no tests and is not marked manual")
    for f in t.get("tests", {}).get("web", []):
        if not os.path.exists(os.path.join(ROOT, "web", f)):
            errors.append(f"{t['id']}: missing web test {f}")
    for p in t.get("tests", {}).get("go", []):
        d = p.replace("beamapp/", "", 1) if p.startswith("beamapp/") else p.lstrip("./")
        if not os.path.isdir(os.path.join(ROOT, d)):
            errors.append(f"{t['id']}: missing go package {p}")
if errors:
    print("\n".join(errors))
    sys.exit(1)
print(f"plan ok: {len(ids)} tasks")
