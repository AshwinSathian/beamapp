---
description: Work through the implementation plan task by task until a milestone is done or a blocker appears.
argument-hint: "[milestone, e.g. M1]"
---

Repeat `/next-task` for tasks in milestone $ARGUMENTS (default: the lowest milestone with unchecked tasks).
Stop when the milestone's tasks are all checked, when a task fails review three times, or when an implementer
reports a spec problem. At the end, run `make ci` and report the milestone exit criteria from
`docs/plan/implementation-plan.md` with evidence for each.
