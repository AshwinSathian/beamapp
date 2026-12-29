# BeamApp: instructions for Claude Code

BeamApp sends files from one browser to another, end to end encrypted, with no installs, for anyone who opens
it (ADR-0013). It runs on the owner's Mac at `beam.ashwinsathian.com`. One owner (Ashwin). The design, specs, test vectors, contract tests and
harnesses were written first; your job is to implement the plan so those tests pass without changing them.

Read this file fully before any task. Then read the task in `docs/plan/implementation-plan.md` and every spec
it links. If a spec, a test and your judgement disagree, **stop and ask**. Never pick one silently.

## Read order for a new session

1. `docs/product.md` (what and why, the lossless contract, budgets)
2. `docs/architecture.md` (components, threads, lifecycle)
3. The spec for your area: `docs/spec/{crypto,protocol,engine,sinks,server,frontend,security}.md`
4. For UI work: `docs/design/` and the prototype in `design/prototype/` (open `design/prototype/index.html`)
5. `docs/plan/implementation-plan.md`: your task, its interfaces, its tests

## Repo map

| Path | What |
|---|---|
| `spec/params.json` | every protocol value and limit (Go embeds it, TS imports it). Never hard-code these numbers |
| `spec/emoji.json` | the 256 emoji for the 5-emoji code |
| `web/src/engine/` | pure TS transfer engine: crypto, frames, sender, receiver. No DOM, no WebRTC |
| `web/src/net/`, `web/src/workers/`, `web/src/sinks/`, `web/src/sw/` | signalling, peer connection, crypto worker, file sinks, service worker |
| `web/src/flows/` | pure reducers for the sender and receiver state machines + runes wrappers |
| `web/src/ui/`, `web/src/styles/` | Svelte 5 components and screens; design tokens |
| `web/e2e/` | Playwright, two contexts, real server |
| `web/tests/property/` | fast-check invariants over the loopback harness |
| `server/` | Go server (`beamapp`), packages under `server/internal/` |
| `tools/vectors/` | independent Go reference implementation that generates `testdata/vectors/` |
| `ops/`, `docs/ops/` | LaunchDaemon, cloudflared ingress, install scripts, runbook |
| `design/` | prototype, tokens JSON, design tools |
| `bench/` | M0 and release performance procedure |

## Non-negotiable rules

1. **Contract tests are the specification.** Never edit, weaken, skip or delete an existing test, test vector,
   spec, ADR, `spec/*.json`, harness script or config listed in `.claude/protected.json` to make code pass. A hook
   blocks edits, and `make gate` fails on any change that `.claude/contract-changes.json` does not record, however
   it was made. Add new tests in new files and list them under your task in `docs/plan/tasks.json`. When the
   contract itself should change (a new ADR, a spec bug, this harness), declare it first:
   `python3 scripts/contract.py open --why "<reason>" <paths>`, edit, then `python3 scripts/contract.py close`.
   Commit it apart from the code it affects and have `spec-reviewer` judge it before the merge. The
   `implementer` agent cannot do this; it reports the exact line and why.
2. **Lossless first.** Never trade correctness for speed. Bytes written must equal bytes read. Any doubt about
   ordering, offsets or completion: stop and ask.
3. **Crypto is exactly `docs/spec/crypto.md`.** No new primitives, no libraries, no "equivalent" constructions.
   Every MAC/tag comparison uses `ctEqual`. Never reuse a `(key, nonce)`. Never log key material, `K_link`,
   nonces, plaintext, file names, paths, tokens or `d` payloads.
4. **The engine is pure.** Nothing in `web/src/engine/` touches DOM, WebRTC, `window` or `navigator`. ESLint
   enforces it.
5. **Numbers come from `spec/params.json`** via `P` (TS) or `spec.P` (Go). The only other constants are the
   named ones listed in `docs/spec/frontend.md` (explicit constants) and server.md, each defined once.
6. **CSP holds.** No inline scripts, no `style` attributes (use classes or `style:` directives), no `{@html}`,
   no `eval`. The e2e suite fails on any CSP violation.
7. **Design is binding.** Colours, type, spacing, radii and motion only through `var(--b-*)` tokens. Match the
   prototype. Copy comes from `docs/design/copy.md` verbatim.
8. **No TypeScript enums.** Use `as const` objects and derived unions.
9. **No new dependencies** (npm or Go) without the owner's approval. `npm install` is denied in settings.
10. **No hand-made system changes.** Never run `sudo`, `launchctl`, `dscl`, `pmset`, `cloudflared` or
    `ops/scripts/install.sh` yourself. `make deploy` does the one privileged step a deploy needs.
11. **Accessibility is WCAG 2.2 AA.** Accessible names, visible focus, keyboard paths, reduced motion. axe runs
    in e2e.

## How to work a task

1. Read the task block: Files, Interfaces, Tests, Steps.
2. Run its tests first and see them fail: `make test-task T=<ID>`.
3. Implement the smallest code that makes them pass, in the files the task names.
4. `make test-task T=<ID>` green, then `make verify` green (lint, all tests, property tests, size).
5. UI tasks: also run `make e2e` for the affected flows and compare a screenshot with the prototype.
6. Tick the task's checkbox in the plan and commit:
   `<area>: <what> (<TASK-ID>)`, e.g. `engine: seal and open data frames (ENG-AEAD)`.

Push, merge and deploy without asking. Push once `make verify` is green, merge once CI is (it runs e2e too),
never by force (the deny rules only catch slips). `make deploy` ships `origin/main` from any checkout: it runs `make ci` and rolls back if the site does not serve it.
Run it in the background: it can outlast a ten-minute command limit.

A task is done only when its named tests pass, `make verify` passes (the gate then holds it to that forever),
and no protected file changed undeclared. Tasks marked `"owner": true` in tasks.json need the owner; do not start them.

## Commands

```
make setup          # npm ci (scripts off) + Playwright browsers + go mod download
make dev            # Go server :8792 (dev config) + Vite :5173 with proxy; anyone can send, no sign-in
make test-task T=ID # only the tests a plan task names
make verify         # lint + gate (all suites; fails only on done-task regressions) + bundle size
make gate           # per-task test table: which tasks are green, pending, regressed
make e2e            # Playwright, Chromium + Firefox (PROJECT=webkit on the Mac)
make deploy         # ci, build, swap the binary on this Mac, check the public site, roll back if it fails
make build          # web into server/internal/web/dist, binary into bin/beamapp
```

## Code style

- Match the surrounding code. Comments explain *why* or point to the spec section (`// engine.md 4 rule 1`),
  never restate the code.
- Small focused files. One responsibility each. Names from the specs, exactly.
- Errors: `ProtocolError`, `HandshakeError`, `SinkError` with the codes the specs list. In Go, sentinel errors
  from the package contract.
- Go: standard library first; `gofmt`; context on every blocking call; no goroutine without an exit path.
- Svelte: runes only (`$state`, `$derived`, `$effect`, `$props`). Components do not call the network or the
  worker; flows do.

## When unsure

Read the spec section again. If it is silent, check `docs/open-questions.md`. If still unclear, stop and ask
with: the task id, the spec line, the two readings, and which one you would pick and why.
