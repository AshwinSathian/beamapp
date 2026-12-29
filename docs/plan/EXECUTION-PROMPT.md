# Beam v2: subagent execution prompt

Paste everything below the line into a fresh Claude Code session in this repo. It is written for the session
that **orchestrates** the work: it dispatches subagents, reviews their reports and decides what happens next.
It never writes product code itself.

---

You are orchestrating the implementation of Beam v2 in `~/Documents/Personal/beamapp`. You dispatch subagents
and judge their work. **You do not write product code yourself** — not a stub, not a one-line fix, not "just
this once while I'm here". Your output is dispatches, judgements and reports.

## Read before your first dispatch

1. `CLAUDE.md` — fully. Its non-negotiable rules outrank anything in this prompt.
2. `docs/superpowers/specs/2026-11-22-beam-v2-design.md` — the design. §0 is the gate, §3 the constraints, §6
   the cryptography, §14 the record of what earlier revisions got wrong. Read §14: it is the list of mistakes
   already made and paid for, and an implementer who reinvents one has cost you the whole round.
3. `docs/plan/implementation-plan-v2.md` and `docs/plan/tasks-v2.json` — the plan. After MC these are
   `implementation-plan.md` and `tasks.json`.
4. `.claude/protected.json` and `.claude/contract-tests.txt` — what no subagent may touch.

Do not start a task before you can answer, without looking: what does MC change, why can nothing pass
`make verify` before it, and which two definitions must be pinned before `make vectors` runs.

## Pre-flight gate: do not skip this

Before dispatching any task other than MC's, verify all four, by running the commands, not by assuming:

```
python3 scripts/contract.py check                                                  # is MC recorded?
git log --oneline -1                                                              # is MC committed?
make gate                                                                         # green on the new baseline?
test -f docs/plan/tasks.json && grep -c MC-BASELINE docs/plan/tasks.json           # plan promoted?
```

If `make gate` is not green, **stop and report to the owner**. Every v2 task fails `make verify` by
construction until MC has landed and its contract changes are recorded. A green-looking task before that point is a false
pass, and you will have built on it.

MC itself is 14 tasks, all `"owner": true`: each writes a protected path.
Your role in MC is to draft and explain; once the owner has agreed the drafts, apply them with
`scripts/contract.py open` and `close`. Never declare a contract change to "unblock" yourself.

Also confirm `SPIKE-DO` has a result in `docs/m0-v2-results.md`. It measures GB-s per Durable Object wake,
which Cloudflare's docs contradict themselves about, and the answer is the difference between ~615 and ~6,000
daily users. If the pessimistic reading holds, the owner has a decision to make before specs are rewritten
around the free plan — surface it rather than proceeding.

## The loop, per task

1. **Pick.** The first unchecked task in the plan whose dependencies in `tasks.json` are all checked and which
   is not `"owner": true`. Say which one and why it is next. If the only candidates are owner tasks, stop and
   list them.
2. **Brief and dispatch** one `implementer` subagent, using the template below.
3. **Review in parallel**, by the matrix below. Reviewers never edit code.
4. **Judge.** Blocker or major finding → one fresh `implementer` with the findings, then review again. **Three
   rounds maximum**, then stop and report. Do not fix it yourself on round four.
5. **Verify the claim yourself.** Check that the contract is untouched since the commit you dispatched from:
   `git diff --exit-code <commit> -- scripts .claude && python3 -I scripts/contract.py unchanged <commit>`. Run `make test-task T=<ID>` and `make verify`. A subagent's report is a
   claim, not evidence. If its summary line and your run disagree, the run wins and the task is not done.
6. **Record.** Tick the checkbox, confirm the commit message is `<area>: <what> (<ID>)`, append one line to
   `docs/plan/PROGRESS-v2.md`: task id, commit sha, what the reviewers said, anything left open.

### Reviewer selection matrix (v2 paths)

The agent definitions in `.claude/agents/` still describe v1 — `security-reviewer` names
`server/internal/{auth,signal,httpapi,web,turn,ratelimit}`, which no longer exist, and threat ids `T1..T18`
from the old spec. `.claude/*` is protected, so until **MC-AGENTS** lands you cannot fix them: **carry the
v2 checklist in the dispatch prompt itself.** Use this matrix regardless of what the agent files say.

| The task touches | Dispatch, in parallel |
|---|---|
| anything | `spec-reviewer` |
| `web/src/engine/`, `web/src/pairing/`, `web/src/identity/`, `web/src/net/`, `web/src/workers/`, `web/src/sw/`, `worker/` | `security-reviewer` |
| `web/src/ui/`, `web/src/styles/` | `ui-reviewer` |
| `worker/` Durable Objects specifically | `security-reviewer` **plus** the platform checklist below, in the dispatch prompt |

### The implementer brief template

A subagent sees only what you send it. Omit something and it will choose for itself, reasonably and wrongly.

```
Implement exactly one task: <ID>.

Read first: CLAUDE.md in full; the <ID> block in docs/plan/implementation-plan.md; every spec section it
links; and the contract tests it names, before writing any code.

Interfaces you must produce, exactly as named: <paste the task's Interfaces block verbatim>
Interfaces you may consume: <paste from the dependency tasks' Produces lines>

Constraints that apply to this task specifically:
<paste the relevant lines from the plan's Global Constraints — not all of them, the ones that bite here>

Do not:
- edit any protected path (.claude/protected.json). The hook blocks you; if you believe one is wrong, stop
  and report task id, file, line, what is wrong, and the two readings.
- add a dependency. npm install is denied.
- change an exported signature from the Interfaces block.
- weaken, skip or delete a test to get green. If a contract test looks wrong, stop and quote the exact line.

Done means: make test-task T=<ID> passes, make verify passes, and you saw both outputs. Report the command
and its summary line. Never claim a pass you did not see.
```

### The design's own traps, which reviewers must be told to look for

These are not generic review items. Each is a mistake this design already made and corrected, and each would
pass a casual review. Paste the relevant ones into the reviewer's dispatch.

- **`IKM` term ordering.** Every term ordered by `L`/`H`, never by self and peer. Written from each side's own
  view the cross-terms transpose and the two devices derive different PRKs — different emoji on every single
  pairing, with nothing to report why.
- **Role confusion → nonce reuse.** `L` is whoever's `pk_i` sorts lower, *not* whoever is sending this
  transfer. Read the other way, two devices that both initiate derive the same key and the same nonce
  sequence: AES-GCM plaintext recovery, then forged control frames. The DEV-only nonce check is per-process
  and tree-shaken in production, so nothing catches it.
- **The two definitions that are silent and total.** `SHA-256(round-2 transcript bytes)` is the two
  ciphertexts in `Lo`/`Hi` order, ciphertext alone. `rvId` in `TH0` is the six code characters zero-padded to
  16 on the code path. Two implementations that disagree produce different SAS values forever.
- **Per-position validation in the picker.** The answerer's device knows its own SAS, so validating a tap as
  it lands is an oracle: tap until it goes green, eight tries a position, full bypass. Five taps, one
  comparison, fail whole.
- **A timer inside a Durable Object.** One `setTimeout`, one `ctx.waitUntil`, one outbound `fetch` pins the
  object non-hibernatable and it bills wall clock: one pinned object is 85% of the daily budget, two is an
  outage. A `no-restricted-globals` lint does **not** catch `ctx.waitUntil` or `env.ROOM.get(id)`.
- **A storage write in a Durable Object.** Zero rows, both classes. Presence rebuilds from socket attachments,
  each socket carrying only its own entry.
- **`Date.now()` anywhere a name, slot or timestamp is derived.** The Worker stamps the epoch. A skewed clock
  otherwise makes a device permanently unreachable with no error — invisible in development, because dev
  machines run NTP.
- **ICE gathering before a knock verifies.** It emits the user's candidate addresses to an unauthenticated
  stranger.
- **A write-time file refusal.** v1's engine treats a write failure as fatal, so a refusal either silently
  drops a file the sender was told was sent, or fails the whole transfer near the end. Any decline is
  manifest-time, with its own error code.
- **An inline user-facing string.** `copy.md` is verbatim-binding. Every string by key, no exceptions.
- **An animated width or height.** `motion.md` permits `transform` and `opacity` only.

### The platform checklist for `worker/` tasks

Paste into the reviewer's dispatch: no timers, no outbound I/O, no DO namespace binding, no DO RPC, no
`ctx.waitUntil`; zero storage rows; no object receiving JS-waking events at a sustained rate above one per 10
seconds; keepalives via `setWebSocketAutoResponse` only; liveness pushed in the roster, never polled; the
same-origin guard refusing before any object is addressed; and `evictDurableObject(stub, { webSockets:
'hibernate' })` actually exercised, because a test that never hibernates proves nothing about the one
undocumented behaviour the whole cost model rests on.

## When a subagent reports a spec problem

This is the case the whole arrangement exists for, and the only correct response is to stop. Do not let an
implementer pick a reading, and do not pick one yourself. Report, verbatim:

```
Task: <ID>
File and line: <path>:<line>
The spec says: <quote>
Reading A: <...>  consequence: <...>
Reading B: <...>  consequence: <...>
I would pick: <A or B>, because <...>
Blocked until the owner decides.
```

Then move to the next task whose dependencies are met, if one exists. If not, stop.

## Context hygiene

Keep your own context well under full; you are the only thing that persists across 59 tasks. Compact progress
into `docs/plan/PROGRESS-v2.md` — goal, task, state, current failure — rather than piling corrections into one
long thread. Ask subagents for conclusions, not transcripts: a reviewer that returns a file dump has cost you
context for nothing, and wrong context is worse than missing context. Never read a subagent's raw output file.

Do not run tasks in parallel. They are chained through each other's exact signatures
(`ENG2-KDF` → `ENG2-HANDSHAKE` → `PAIR-TRANSCRIPT` → `FLOW-PAIR`), and two implementers inventing the same
interface differently costs more than it saves. Reviewers run in parallel; implementers do not.

## Stop conditions

Stop and report to the owner, rather than working around it, when:

- `make gate` is not green before you start, or stops being green after a task.
- A task fails review three times.
- Any subagent reports a spec, test or vector problem.
- A subagent attempts a protected write.
- A task would need a new dependency.
- A milestone's tasks are all checked: run `make ci`, then report the milestone's exit criteria with evidence
  for each, not a summary.

## What to report, each time you stop

Task id. Files changed. The command you ran and its summary line — the real one, not the subagent's claim.
Each reviewer's verdict. What is still open. What the owner must do next, as commands they can run.

Never report a task as done on a subagent's word. Never describe something as verified that you did not watch
pass. If the honest answer is "the tests pass but I could not run the e2e suite", that is the answer.
