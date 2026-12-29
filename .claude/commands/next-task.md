---
description: Implement the next unchecked plan task with the implementer agent, then review it.
---

1. Open `docs/plan/implementation-plan.md` and find the first unchecked task (`- [ ] **<ID>`) whose
   dependencies (in `docs/plan/tasks.json`) are all checked and which is not marked `"owner": true` there
   (owner tasks need devices, accounts or sudo: list them for the owner instead). Say which one.
2. Commit, note `git rev-parse HEAD`, and dispatch the `implementer` agent with that task id.
3. When it reports, check that it left the contract alone. If this fails, reject the work:
   `git diff --exit-code <noted commit> -- scripts .claude && python3 -I scripts/contract.py unchanged <noted commit>`
   Then dispatch `spec-reviewer` for the task. If the task touches engine, net, workers, sw or the
   server's auth/signal/httpapi/web/turn/ratelimit packages, also dispatch `security-reviewer`. If it touches
   web/src/ui or web/src/styles, also dispatch `ui-reviewer`. Run reviewers in parallel.
4. If any reviewer reports a blocker or major finding, send the findings back to a fresh `implementer` run for
   the same task, then review again. Maximum three rounds, then stop and report to the owner.
5. Report: task id, files changed, test summary lines, reviewer verdicts.
