# Beam v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. In this repo the ready-made path is
> `/next-task` or `/run-plan M1`. Steps use checkbox (`- [ ]`) syntax.
>
> **This file is not live yet.** It becomes `docs/plan/implementation-plan.md` inside task MC-BASELINE, together
> with `tasks-v2.json` becoming `tasks.json`. Until MC lands, no task here can pass `make verify`.

**Goal:** Turn Beam from an owner-hosted, link-per-transfer tool into a public, account-free device-to-device
transfer app: paired devices listed wherever they are, a ten-minute window to meet a device on your network,
and one pairing ceremony per pair that a camera performs or five taps complete.

**Architecture:** The Go server is deleted. A Cloudflare Worker serves static assets and upgrades `/ws`; two
SQLite-backed Durable Object classes hold presence and rendezvous in memory with zero storage rows, no timers
and no outbound I/O. The transfer engine, sinks and service worker survive unchanged apart from the `beam/v2`
key schedule. Read `docs/superpowers/specs/2026-11-22-beam-v2-design.md` in full before any task.

**Tech Stack:** TypeScript 6.0, Svelte 5.57, Vite 8, Vitest 5, fast-check 4, Playwright 1.65; Cloudflare
Workers + Durable Objects (`wrangler`, `@cloudflare/workers-types`, `@cloudflare/vitest-pool-workers`);
WebCrypto only; `uqr` and `jsqr` (both already in `web/package.json`). Go remains only for `spec/` and
`tools/vectors/`.

**Spec:** `docs/superpowers/specs/2026-11-22-beam-v2-design.md` (revision 4) is the source. MC rewrites
`docs/spec/{crypto,protocol,engine,frontend,security,parameters}.md`, adds `docs/spec/worker.md`, and extends
`docs/design/{copy,screens}.md`; from M1 onward those rewritten specs are what tasks argue from.

**Task count: 58 (18 needing the owner).** The design doc estimated 90–110. The difference is granularity, not
scope: setup, configuration and scaffolding are folded into the task whose deliverable needs them, and the
estimate counted those separately. Every design section maps to a task here; §14 of the design is history and
owns none.

## Global Constraints

- **Nothing here can start before MC completes and the owner has moved `contract-baseline`.** `make verify`
  fails by construction until then.
- Contract tests, vectors, specs, ADRs, design docs and `spec/*.json` are protected (hook enforced). Never edit
  one to make code pass; stop and report.
- Every number from `spec/params.json` via `P` (TS) or `spec.P` (Go). New blocks: `room`, `code`, `pair`,
  `budget`.
- Crypto exactly as the rewritten `docs/spec/crypto.md`: P-256 ECDH, HMAC-SHA-256, AES-256-GCM, HKDF built from
  HMAC. WebCrypto only. `ctEqual` for every MAC, tag and commitment comparison. No new primitive, no PAKE.
- `L` is the side whose 65-byte `pk_i` sorts bytewise lower; `H` the other; `dirTag = 1` for L→H. Round 1
  orders by `pk_e` under the distinct subscripts `Lo`/`Hi`. Abort on `pk_e` or `pk_i` equality.
- Engine (`web/src/engine`) stays pure: no DOM, WebRTC, `window`, `navigator`.
- **No `setTimeout`, `setInterval`, outbound `fetch`, DO namespace binding, DO RPC or `ctx.waitUntil` anywhere
  in `worker/`'s Durable Object tree.** Enforced by `no-restricted-syntax` and `no-restricted-properties`.
- **No Durable Object may receive JS-waking events at a sustained rate above one per 10 seconds.** Bursts that
  complete inside one window are free.
- **Zero storage rows in both DO classes.** Presence rebuilds from socket attachments; each socket carries only
  its own entry.
- Nothing derives a name, slot or timestamp from `Date.now()`. The Worker stamps `{epoch, serverTimeMs}` on
  every `/ws` accept.
- CSP and every security header live in `_headers`, generated at build time from one TypeScript constant. The
  Worker never sits on the asset path; `run_worker_first` is not used.
- UI only through `var(--b-*)` tokens; copy verbatim from `docs/design/copy.md` by key, never inline; screens
  match the rows added to `docs/design/screens.md`.
- `motion.md` §3: animate `transform` and `opacity` only. Never width or height.
- No TypeScript enums. No new dependency beyond the three dev dependencies MC-DEPS names.
- Initial JS ≤ 80 KB gzipped; `uqr`, `jsqr`, zip and hashing behind dynamic `import()`.
- WCAG 2.2 AA. Filenames inside `<bdi>`. English only.
- Commit format `<area>: <what> (<TASK-ID>)`. Never push. Never run system-changing commands.

## Review Focus

Input classes the spec implies that no task's happy path exercises, most likely to bite first. Each names the
task that adds the test, in a new test file.

1. **A device whose clock is hours off** derives an epoch no peer uses, so it listens on a name nobody rings
   and rings names nobody holds — silent, total, unattributable, and invisible in development because dev
   machines run NTP. Owner: **W-WS** adds `worker/ws.epoch.test.ts` (a client whose local clock differs by more
   than one epoch from the server stamp refuses to attach and surfaces `clock_skew`, never silence).
2. **A SAS containing the same symbol twice** (~3.9% of pairings). A candidate generator that excludes symbols
   used in earlier steps makes the true symbol absent and sends an honest user to "It's not here". Owner:
   **PAIR-PICK** adds `pairing/candidates.test.ts` (over 10,000 generated steps: the true symbol is always
   present, the eight are distinct, and its index is uniform).
3. **Camera permission denied or absent**, which must fall through to the picker with the rendezvous intact —
   while a mismatch, an "It's not here" and an expiry all burn it. Owner: **PAIR-SCAN** adds
   `web/src/pairing/scan.denied.test.ts` (a `NotAllowedError` from `getUserMedia` leaves the rendezvous claimable and
   enters picker step 1).
4. **Two tabs of the same browser profile**, which share one static identity key, so both sides of a pairing or
   both ends of a knock can be the same device. Owner: **ID-STORE** adds `web/src/identity/singleTab.test.ts` (a second
   tab fails to take the Web Lock and shows `another_tab`; a handshake against an equal `pk_i` or `pk_e` aborts
   with `self_pairing`).
5. **Storage evicted between two reads in one session** (iOS, seven days without a visit, or a quota sweep): the
   pair list must empty cleanly into the zero-paired state, not throw mid-render or send to a pair whose secret
   has gone. Owner: **ID-STORE** adds `web/src/identity/evicted.test.ts` (a store that starts populated and returns
   empty on the next read yields the zero-paired state and no unhandled rejection).

---

## Milestone MC: the contract commit (owner-gated, indivisible)

All of MC lands as one commit. Every task is `"owner": true` in `tasks-v2.json`: each writes a protected path,
and `BEAMAPP_ALLOW_SPEC_EDIT=1`, `make vectors` and `git tag` are all denied to Claude. Work them in order; do
not commit until MC-BASELINE passes `scripts/check-plan.py`.

- [ ] **MC-DEPS** Approve and install the three dev dependencies (owner)

**Files:** Modify `web/package.json`, `web/package-lock.json`.

- [ ] Step 1: Owner runs `npm install -D wrangler @cloudflare/workers-types @cloudflare/vitest-pool-workers`
  in `web/`, pinning exact versions at least two weeks old.
- [ ] Step 2: Confirm `jsqr@1.4.0` and `uqr@0.1.3` are already present as runtime dependencies; add neither.
- [ ] Step 3: Record the chosen versions in `docs/spec/worker.md` §1 so the Worker spec pins its toolchain.

- [ ] **MC-SPEC-CRYPTO** Rewrite the crypto spec for `beam/v2`

**Files:** Modify `docs/spec/crypto.md`. New ADR `docs/adr/0013-pairing-and-sas.md`.
**Interfaces:** Produces the three label tables (`pair0`, `pair`, `session`) that ENG2-* implement.

- [ ] Step 1: Replace §1–§7 per design §6. Three schedules, each with its own exhaustive label table. Session
  labels `sig/l2h`, `sig/h2l`, `ctrl/l2h`, `ctrl/h2l`, `data/l2h`, `data/h2l`, `conf/l`, `conf/h`, `commit`,
  `sas`. Pairing table adds `pair/secret`. `pair0` carries only its two `sig` labels. A **fourth table** —
  "derived directly from `pairSecret`" — holds `knockTag`, `kKnock` and `rvId` as `sign()` calls on the
  non-extractable key; `knock` is **not** a session expand-label, because a knock starts a session and no
  session PRK exists when one is built.
- [ ] Step 2: Write the two-round transcript verbatim from design §6, including `u8(len(rvId))`, the
  length-prefixed `id`, `u16be(modes)` with the reserved staged-identity bit, and `TH_pair` committing to `TH0`
  and `SHA-256(round-2 transcript bytes)`.
- [ ] Step 3: State the three things the design states plainly: at first contact the PRK is unauthenticated and
  the human check is the sole authenticator; the SAS is 40 bits with the human channel machine-exact on the
  scan path and 15 bits on the picker; the `pairSecret` non-extractability claim covers a portable copy and
  nothing more.
- [ ] Step 4: Replace `slotId` in the signalling AAD with a **fixed 16-byte** `rvId`, and say the length is
  fixed because the AAD is a bare concatenation. `pairId_t` does not exist; the session transcript binds the
  `rvId` actually met at.
- [ ] Step 5: Pin the two definitions that are silent-and-total if two implementations disagree:
  `SHA-256(round-2 transcript bytes)` is the two round-2 **ciphertexts** concatenated in **`Lo`/`Hi`** order
  (the round-1 ordering, since `L`/`H` is unknown before decryption), ciphertext alone and not the wire frame;
  and `rvId` inside `TH0` is the six code characters' ASCII bytes zero-padded to 16 on the code path, or the
  knock's `rvId` on the doorbell path.
- [ ] Step 6: Three aborts, not two: `pk_e` equality, `pk_i` equality, and a peer `pk_i` equal to either
  ephemeral public in the transcript.
- [ ] Step 7: ADR-0013 records the rejected alternatives with their numbers: compare-and-confirm (0–13.3%
  measured human failure, and the guess is the win), compare-and-select (the `g × 1/N` arithmetic), the typed
  code as a key (30 bits), CPace (2^-30 per attempt with no human step), and the three-round commit-and-reveal
  (unevaluable; see design §6).

- [ ] **MC-SPEC-PROTOCOL** Rewrite the wire protocol

**Files:** Modify `docs/spec/protocol.md`. New ADR `docs/adr/0014-rooms-doorbells-rendezvous.md`.
**Interfaces:** Produces every frame and close code NET2-SIGNAL and the DO tasks implement.

- [ ] Step 1: Delete slots, claims, invites and owner sessions. Define the three name spaces — `dev:`, `code:`,
  `pair:` — their owners and their lifetimes.
- [ ] Step 2: Define the join envelope (including the server's `{epoch, serverTimeMs}` stamp), the roster push
  with per-member `lastSeen`, the pairing rounds, the knock frame and the control frame that carries `dk`.
- [ ] Step 3: Port the `server.md` rules that must survive, as a table with one row each and the v2 test that
  pins it: resume tokens and socket replacement, the 12,288-byte `d` cap, the per-connection send queue, close
  codes `4008`, `1008`, `1009`, `1012`, and the `/ws` same-origin guard.
- [ ] Step 4: ADR-0014 supersedes 0002, 0004, 0006, 0007 and 0011, and records why per-pair presence objects
  were rejected (socket count linear in pair count; the pair-set announcement linking a device's networks).

- [ ] **MC-SPEC-WORKER** Write the Worker spec; delete the server spec

**Files:** Create `docs/spec/worker.md`. Delete `docs/spec/server.md`. New ADR
`docs/adr/0015-cloudflare-worker-hosting.md`.

- [ ] Step 1: Package layout for `worker/`, the two DO classes, both name spaces per class, and the routing
  table.
- [ ] Step 2: The five rules of design §5 as normative requirements: zero rows, no timers or outbound I/O,
  per-connection token buckets with their close codes, one knock per doorbell socket then close, liveness by
  pushed `lastSeen`.
- [ ] Step 3: The free-plan budget table — DO requests, DO duration, rows written, account storage — each with
  its ceiling behaviour, and the sustained-rate design constant. Record both billing readings and that Spike 1
  decides between them.
- [ ] Step 4: The header set as a `_headers` contract: every header `server/internal/web/web.go` produced, the
  2,000-character line cap, and the build-time generation from one constant.
- [ ] Step 5: The injectable IP source, the /64 normalisation rule, and the static room secret with the epoch
  inside the HMAC input.

- [ ] **MC-SPEC-ENGINE-FRONTEND** Update the engine and frontend specs

**Files:** Modify `docs/spec/engine.md`, `docs/spec/frontend.md`.

- [ ] Step 1: `engine.md`: new signatures for `transcriptHash` (four public keys, no `slotId`),
  `deriveKeySchedule` (no `kLink`; a `schedule` discriminant), `sealSig`/`openSig` (16-byte `rvId`), and
  `hkdfExtract` taking a `CryptoKey`.
- [ ] Step 2: `frontend.md`: routes, the `SignallingClient` constructor, and the explicit constants list —
  removing `turnFallbackAfterMs`, adding the keepalive interval, the slot length and the candidate count.
- [ ] Step 3: State that `OPFS_SINK_ENABLED` stays `false` and that `SEC-TT` now points at `_headers`.

- [ ] **MC-SPEC-SECURITY-TESTING** Update the security and testing specs

**Files:** Modify `docs/spec/security.md`, `docs/testing.md`, `docs/spec/parameters.md`.

- [ ] Step 1: `security.md`: the design §6 threat table verbatim, including the four residuals that are stated
  rather than closed — doorbell squatting, the presence oracle, the free-plan quota kill switch, and the static
  key harvestable by a party who completes round 2 and cancels.
- [ ] Step 2: `testing.md`: how a Durable Object is tested (`vitest-pool-workers`, `evictDurableObject`,
  `--max-workers=1 --no-isolate`), how two browsers are tested against one, and that the scan path is
  Chromium-only in e2e with the picker covered on all three projects.
- [ ] Step 3: `parameters.md`: document every new `spec/params.json` key.

- [ ] **MC-PARAMS** New `spec/params.json` and its protected test

**Files:** Modify `spec/params.json`, `spec/params_test.go`, `spec/params.go`.
**Interfaces:** Produces `P.room`, `P.code`, `P.pair`, `P.budget`, `P.signalling`.

- [ ] Step 1: Delete the `slot`, `auth`, `turn` and `server` blocks and the dead `rate` and `transfer` keys.
- [ ] Step 2: Add `room.memberCap`, `room.windowMs`, `room.epochMs`, `room.overlapMs`; `code.len`,
  `code.alphabet`, `code.ttlMs`; `pair.candidates`, `pair.sasLen`, `pair.knockSlotMs`, `pair.dkRotateEpochs`,
  `pair.graceEpochs`; `budget.ceremonyPerHour`, `budget.ceremonyPerDay`, `budget.knockPerPairPerMin`,
  `budget.msgPer10s`, `budget.msgPerConn`, `budget.connLifetimeMs`; `signalling.keepaliveMs`.
- [ ] Step 3: Rewrite `params_test.go` to assert the new keys present and non-zero, and that
  `code.alphabet` is 32 symbols excluding `I`, `L`, `O`, `U`.
- [ ] Step 4: Set `signalling.keepaliveMs` to the value Spike 1 measured, not 45,000 by default — it is worth
  more headroom than any other constant (design §3.4).

- [ ] **MC-VECTORS** Regenerate the reference vectors (owner runs `make vectors`)

**Files:** Modify `tools/vectors/main.go`, `tools/vectors/main_test.go`, all six `testdata/vectors/*.json`.

- [ ] Step 1: Rewrite the Go reference for the two-round pairing transcript, the session transcript, the three
  label tables, the renamed labels and the 16-byte `rvId` in every AAD.
- [ ] Step 2: Emit new fixtures: `pair0.json`, `pair.json`, `session.json`, plus the regenerated `sig.json`,
  `data.json`, `ctrl.json`. Each pairing vector carries both sides' keys so a test can check the `L`/`H`
  ordering and the equality aborts.
- [ ] Step 3: Add a vector whose two `pk_i` are equal and one whose two `pk_e` are equal, each expecting an
  abort — the reflection cases.
- [ ] Step 4: Owner runs `make vectors`; `go test ./tools/vectors` passes.

- [ ] **MC-ERRORS** New error catalog

**Files:** Modify `web/src/flows/errors.ts`, `web/src/flows/errors.test.ts`, `docs/design/copy.md` §7.

- [ ] Step 1: Remove `link_invalid`, `slot_not_found`, `slot_expired`, `already_claimed`, `login_failed`,
  `session_expired`, `connect_failed_relay_off`.
- [ ] Step 2: Add `sas_mismatch`, `pairing_declined`, `code_invalid`, `code_expired`, `code_claimed`,
  `room_full`, `at_capacity_worker`, `at_capacity_objects`, `no_direct_path`, `pair_unknown`, `clock_skew`,
  `self_pairing`, `another_tab`, `camera_unavailable`.
- [ ] Step 3: Update the protected `errors.test.ts` exact-ordered-array assertion to the new list.
- [ ] Step 4: Write each code's catalog entry in `copy.md`. Do **not** reuse `already_claimed` (its string
  mentions a link) or `connect_failed_relay_off` (its string promises a temporary condition that §3.3 makes
  permanent).

- [ ] **MC-COPY** The pairing and discovery copy section

**Files:** Modify `docs/design/copy.md`.

- [ ] Step 1: Add the ceremony table from design §9 verbatim, keys included.
- [ ] Step 2: Add the remaining ~20 keys design §9 lists, each with the title/body/primary/secondary treatment
  `copy.md` §7 requires.
- [ ] Step 3: Add a **date format** row to the formats table: `Intl.DateTimeFormat` day plus abbreviated month,
  "today" and "yesterday" for the last two days, tabular numerals. Three features depend on it.
- [ ] Step 4: Check every string against T3 — one dry touch on idle, empty and done screens only, never near
  the five symbols, the mismatch or an error.

- [ ] **MC-SCREENS** The screens table

**Files:** Modify `docs/design/screens.md`.
**Interfaces:** Produces the BeamLine `from`/`to`/`track`/`stage` values and object column every UI task reads.

- [ ] Step 1: Add one row per state in `screens.md`'s locked format: home (0 devices / ≥1 / mid-transfer),
  network (closed / open / empty / empty-but-paired-elsewhere / over cap), show-a-code, code entry (+ expired,
  + claimed), scan (pre-permission / scanning / denied / stray QR), picker ×5, mismatch, paired, incoming pair
  request, incoming transfer, auto-accept offer, duplicate device, Settings, both capacity states,
  no-direct-path. ~22 rows.
- [ ] Step 2: Every `ErrorCode` from MC-ERRORS gets a stage label and both node states (finding M7 exists
  because that was once missing).
- [ ] Step 3: Record the flow rule that "Choose files" is **absent** at zero paired devices and "Show a code"
  is primary, since a flow test will assert it.
- [ ] Step 4: Record that a running transfer owns the screen, so no row is ever in a transferring state and the
  header BeamLine is the only `role="progressbar"`.

- [ ] **MC-HARNESS** Repoint the build, test and CI harness off the Go server

**Files:** Modify `Makefile`, `web/playwright.config.ts`, `web/e2e/fixtures.ts`, `web/.size-limit.json`,
`web/tsconfig.json`, `web/eslint.config.js`, `web/vite.config.ts`, `.github/workflows/ci.yml`.

- [ ] Step 1: `Makefile`: `dev` runs `wrangler dev` plus Vite; `build` outputs to `worker/dist`; `test-go` keeps
  only `spec` and `tools/vectors`; drop `fuzz`; `e2e` loses its `SRV-MAIN` grep.
- [ ] Step 2: `playwright.config.ts`: `webServer` starts `wrangler dev`, not `go run`. Delete
  `OWNER_PASSPHRASE` from `fixtures.ts`. Add the Chromium-only project flags for fake camera streams.
- [ ] Step 3: `.size-limit.json` points at the new dist path; `tsconfig.json` gains the Worker path and
  `@cloudflare/workers-types`.
- [ ] Step 4: `eslint.config.js`: the `no-restricted-syntax` and `no-restricted-properties` rules over
  `worker/**` banning `setTimeout`, `setInterval`, `ctx.waitUntil`, outbound `fetch`, `new WebSocket`, DO
  namespace bindings and DO RPC. A `no-restricted-globals` rule is **not** sufficient — it passes every member
  expression, which is every case that matters. Keep the engine-purity rule as it is.
- [ ] Step 5: `ci.yml`: delete the `go` job's server packages, keep `spec` and `tools/vectors`, add the Worker
  unit job with `--max-workers=1 --no-isolate`.

- [ ] **MC-AGENTS** Repoint the subagent and command definitions

**Files:** Modify `.claude/agents/{implementer,spec-reviewer,security-reviewer,ui-reviewer}.md`,
`.claude/commands/{next-task,run-plan}.md`. All protected.

- [ ] Step 1: `security-reviewer` names `server/internal/auth`, `signal`, `httpapi`, `web`, `turn`,
  `ratelimit` — all deleted — and threat ids `T1..T18` from the old `security.md`. Repoint it at `worker/`,
  `web/src/{identity,pairing,discovery}` and the rewritten threat table.
- [ ] Step 2: `spec-reviewer` step 1 lists protected globs that have changed and runs `make test-task`; update
  the glob list and drop the Go test references.
- [ ] Step 3: `implementer` step 5 says "compare your screen with `design/prototype/`" — keep, and add that
  screens come from the `screens.md` rows MC-SCREENS added.
- [ ] Step 4: `next-task` step 3's reviewer-selection paths are v1; replace with the v2 matrix in
  `docs/plan/EXECUTION-PROMPT.md`.
- [ ] Step 5: Until this task lands, a dispatching session must carry the v2 checklist in the dispatch prompt
  itself, because the agent files cannot be edited outside MC.

- [ ] **MC-BASELINE** Delete the server, regenerate the baselines, promote the plan, retag

**Files:** Delete `server/`, `ops/`, `web/src/flows/owner.svelte.ts`, `web/src/ui/LoginForm.svelte`,
`web/src/net/api.ts` and their tests, and the e2e specs for deleted features. Modify
`.claude/contract-tests.txt`, `docs/plan/tasks-baseline.json`, `docs/plan/tasks.json`,
`docs/plan/implementation-plan.md`, `CLAUDE.md`, `docs/architecture.md`, `docs/product.md`,
`docs/open-questions.md`.

- [ ] Step 1: Delete `server/` (3.3 kLOC plus 3.7 kLOC of tests, 130 test functions) and `ops/`. Remove the 11
  Go entries from `.claude/contract-tests.txt` — `gate.py` fails on a *missing* listed file, so this is not
  optional.
- [ ] Step 2: **Regenerate** `tasks-baseline.json` from the new `tasks.json`. Do not merge: `gate.py` raises
  `BASELINE <tid> no longer owns <kind> test <path>` for all 13 Go pairs otherwise.
- [ ] Step 3: Promote `implementation-plan-v2.md` to `implementation-plan.md` and `tasks-v2.json` to
  `tasks.json`. Run `scripts/check-plan.py` until it passes.
- [ ] Step 4: Update `CLAUDE.md` (repo map, `make dev`, rule 5, the removed Go dependencies),
  `docs/architecture.md`, `docs/product.md`, and move the superseded rows of `docs/open-questions.md` into the
  settled table with ADR references.
- [ ] Step 5: Owner commits everything as one commit, then runs `git tag -f contract-baseline`. **The tag keeps
  its name** — it is embedded in protected `scripts/gate.py` and in CI.
- [ ] Step 6: `make verify` passes on the new baseline. Any failure here means MC is incomplete; do not start
  M1.

---

## Milestone M0: spikes (throwaway, owner-run, before MC)

- [ ] **SPIKE-DO** Measure what the Cloudflare docs do not settle (owner)

**Files:** Create `bench/do-budget/{wrangler.toml,worker.ts,drive.mjs}`, `docs/m0-v2-results.md`.

- [ ] Step 1: Deploy one `RendezvousDO` with hibernation, `setWebSocketAutoResponse`, no crypto and no UI. N
  simulated tabs attach, keepalive, join and leave.
- [ ] Step 2: Measure **GB-s per wake** from `cf_durable_object_*` metrics over an hour — the number that
  decides between ~615 and ~6,000 daily users. Run a variant sending one real message every 9 s to confirm the
  pinning cliff.
- [ ] Step 3: Measure whether the documented 20:1 WebSocket ratio applies to free-plan **quota** enforcement or
  only to billing, by comparing the DO request metric against messages sent.
- [ ] Step 4: Measure Cloudflare's undocumented idle-disconnect threshold, and set `signalling.keepaliveMs` as
  high as it allows. Assert whether `CF-Connecting-IP` is present under the installed `wrangler dev --local`.
- [ ] Step 5: Write `docs/m0-v2-results.md` with numbers, versions and dates. If GB-s per wake lands on the
  pessimistic reading, the owner decides between the Workers Paid floor and a lower capacity target before MC.

- [ ] **SPIKE-ICE** Direct-ICE success between two real mobile networks (owner)

**Files:** Modify `bench/dc-throughput.html`. Create `bench/ice-no-turn.md`.

- [ ] Step 1: Reuse the existing page with TURN removed; attempt 20 connections between two devices on
  different carriers, and 20 between a carrier and a home network.
- [ ] Step 2: Record the direct-path success rate and the failure modes.
- [ ] Step 3: Write the number into `bench/ice-no-turn.md`. It is what design §15 q4 should be decided on.

---

## Milestone M1: the first vertical slice

**Deliverable: two tabs on one machine pair by code and move one file, byte-identical.** Deliberately not the
network list — that needs the injectable IP source and cannot run under `wrangler dev --local` without it.

### Worker shell

- [ ] **W-SHELL** Worker routing, static assets and the generated `_headers`

**Files:** Create `worker/index.ts`, `worker/headers.ts`, `worker/wrangler.toml`, `web/scripts/gen-headers.ts`.
Test: `worker/headers.test.ts`.
**Interfaces:** Produces `SECURITY_HEADERS` (the one constant that owns the CSP) and `renderHeadersFile(): string`.

- [ ] Step 1: Write `worker/headers.test.ts`: every header `docs/spec/worker.md` §4 lists is present with its
  exact value; `/sw.js` carries `Service-Worker-Allowed: /` and `Cache-Control: no-cache`; no rendered line
  exceeds 2,000 characters; the file has at most 100 rules.
- [ ] Step 2: Run `make test-task T=W-SHELL` → fails.
- [ ] Step 3: Implement `SECURITY_HEADERS` as one `as const` object and `renderHeadersFile()` emitting
  `_headers` syntax. Wire `gen-headers.ts` into the Vite build so `_headers` is generated, never hand-edited.
- [ ] Step 4: `wrangler.toml` declares both DO classes under `new_sqlite_classes`, the assets binding, and
  preview plus production environments. **No `run_worker_first`** — on the free tier it returns a bare 429
  with no asset fallback, which would break the capacity screen.
- [ ] Step 5: PASS; `make verify`. Commit `worker: routing, assets and generated headers (W-SHELL)`.

- [ ] **W-WS** The `/ws` upgrade: origin guard, epoch stamp, injectable IP, rate-limit key

**Files:** Create `worker/ws.ts`, `worker/ip.ts`, `worker/epoch.ts`. Test: `worker/ws.test.ts`,
`worker/ws.epoch.test.ts`, `worker/ip.test.ts`.
**Interfaces:** Produces `clientIp(req, env): string` (normalised), `currentEpoch(env): {epoch, serverTimeMs}`,
and the routes `/ws/dev/:devId`, `/ws/code/:codeHash`, `/ws/pair/:rvId`, `/ws/room/:roomId`.

- [ ] Step 1: Write `worker/ip.test.ts`: an IPv4 address passes through whole; an IPv6 address is reduced to
  its **/64 prefix**; two addresses sharing a /64 produce one value; the injected test source overrides the
  header.
- [ ] Step 2: Write `worker/ws.test.ts`: a request without `Origin` is refused; `Sec-Fetch-Site` other than
  `same-origin` is refused; a refused upgrade addresses **no** Durable Object; the accept frame carries
  `{epoch, serverTimeMs}`. And `worker/ws.epoch.test.ts` (Review Focus 1): a client whose clock differs from
  the stamp by more than one epoch refuses to attach and surfaces `clock_skew`.
- [ ] Step 3: Run → fails.
- [ ] Step 4: Implement. The doorbell name is a **path segment** so the one free Cloudflare Rate Limiting rule
  can key on it — per-IP keying leaves wakes per object unbounded. Nothing calls `Date.now()` outside
  `currentEpoch`.
- [ ] Step 5: PASS; `make verify`. Commit `worker: ws upgrade, origin guard and epoch stamp (W-WS)`.

- [ ] **W-DEV** `make dev` and the DO test harness

**Files:** Modify `Makefile` (already repointed in MC), `web/vite.config.ts`, `web/vitest.config.ts`. Create
`worker/testing/harness.ts`.
**Interfaces:** Produces `withRendezvous(fn)` and `withRoom(fn)` helpers that other DO tasks' tests use.

- [ ] Step 1: Wire `wrangler dev` plus Vite with HMR and a `/ws` proxy; confirm `make dev` serves the app and
  upgrades a socket.
- [ ] Step 2: Configure `vitest-pool-workers` for `worker/**` with `--max-workers=1 --no-isolate` — WebSockets
  with Durable Objects are documented as unsupported under per-file storage isolation.
- [ ] Step 3: `harness.ts` exposes `evictDurableObject(stub, { webSockets: 'hibernate' })` so every DO test can
  assert survival across hibernation. This is why the dependency is not optional: a hand-written fake would
  pin our own belief about hibernation, which is the undocumented thing the whole budget rests on.
- [ ] Step 4: Commit `worker: dev server and durable object test harness (W-DEV)`.

- [ ] **DO-RV-CODE** `RendezvousDO`, the `code:` name space

**Files:** Create `worker/rendezvous.ts`, `worker/bucket.ts`. Test: `worker/rendezvous.code.test.ts`,
`worker/bucket.test.ts`.
**Interfaces:** Produces the `RendezvousDO` class with `webSocketMessage`, `webSocketClose` and a
`nameSpaceOf(id): 'dev' | 'code' | 'pair'` discriminant.

- [ ] Step 1: Write `worker/bucket.test.ts`: a connection exceeding `budget.msgPer10s` is closed `1008`;
  exceeding `budget.msgPerConn` is closed `1008`; exceeding `budget.connLifetimeMs` is closed `1012`. And
  `rendezvous.code.test.ts`: a code is claimed exactly once, a second claim is refused with a response
  indistinguishable from an unused code, and the object **writes no storage rows** (assert via the harness).
- [ ] Step 2: Run → fails.
- [ ] Step 3: Implement with the Hibernation API: `acceptWebSocket`, per-socket state in
  `serializeAttachment` (its own entry only, never the roster — the cap is 16,384 bytes), presence rebuilt in
  the constructor from `getWebSockets()`, and `setWebSocketAutoResponse` for keepalives. **No timers, no
  outbound I/O, no storage.**
- [ ] Step 4: Assert via `evictDurableObject` that sockets survive hibernation and the constructor rebuilds.
- [ ] Step 5: PASS; `make verify`. Commit `worker: rendezvous object and code rendezvous (DO-RV-CODE)`.

### Engine: the `beam/v2` schedule

- [ ] **ENG2-KDF** `beam/v2` labels and a `CryptoKey` extract

**Files:** Modify `web/src/engine/kdf.ts`. Test: `web/src/engine/kdf.v2.test.ts`. Depends: MC-VECTORS.
**Interfaces:** `hkdfExtract(saltKey: CryptoKey, ikm: Uint8Array)`, `expandLabel(prk, label, th)`,
`deriveFileKey`, and `signWithPairSecret(key, info)` for the three direct derivations.

- [ ] Step 1: Write `kdf.v2.test.ts` against `testdata/vectors/pair0.json` and `pair.json`: `expandLabel` uses
  `beam/v2/` and reproduces every vector byte for byte; `hkdfExtract` accepts a non-extractable HMAC
  `CryptoKey` and matches the vector; `signWithPairSecret` reproduces `knockTag`, `kKnock` and `rvId`.
- [ ] Step 2: Run → fails.
- [ ] Step 3: Implement. `hkdfExtract` changes from raw bytes to `sign(saltKey, ikm)`; `kdf.ts` already does
  `importKey → sign`, so this is a signature change and no new primitive.
- [ ] Step 4: PASS; `make verify`. Commit `engine: beam/v2 key derivation (ENG2-KDF)`.

- [ ] **ENG2-HANDSHAKE** The two-round transcript, the `L`/`H` rule and the three aborts

**Files:** Modify `web/src/engine/handshake.ts`. Test: `web/src/engine/handshake.v2.test.ts`. Depends: ENG2-KDF.
**Interfaces:** `transcriptHash0({rvId, pkELo, pkEHi})`, `transcriptHashPair({th0, round2Bytes, sides, modes})`,
`deriveKeySchedule({schedule, saltKey, th, ikm})` returning a `KeySchedule` carrying
`schedule: 'pair0' | 'pair' | 'session'`, `orderSides(pkA, pkB)`, `sasEmoji`.

- [ ] Step 1: Write `handshake.v2.test.ts` against the vectors: both sides of a pairing derive the **same**
  PRK, the same confirmation tags and the same five emoji; `orderSides` is total and canonical; the round-2
  transcript bytes are the two ciphertexts in `Lo`/`Hi` order; `rvId` on the code path is the six characters
  zero-padded to 16.
- [ ] Step 2: Add the three abort tests (Review Focus 4): equal `pk_e`, equal `pk_i`, and a `pk_i` equal to an
  ephemeral public each reject with `HandshakeError('self_pairing')` before any DH runs.
- [ ] Step 3: Run → fails.
- [ ] Step 4: Implement. Four public keys in the pairing transcript, no `slotId`. The four-DH `IKM` with every
  term ordered by `L`/`H`, never by self and peer — written from each side's own view the cross-terms
  transpose and the two devices derive different PRKs on every pairing.
- [ ] Step 5: PASS; `make verify`. Commit `engine: two-round pairing handshake (ENG2-HANDSHAKE)`.

- [ ] **ENG2-AEAD** The `beam/v2` AADs, the 16-byte `rvId` and the schedule check

**Files:** Modify `web/src/engine/aead.ts`. Test: `web/src/engine/aead.v2.test.ts`. Depends: ENG2-HANDSHAKE.
**Interfaces:** `sealSig(ks, rvId, dirTag, seq, msg)`, `openSig`, `sealData`, `openData`, `sealCtrl`, `openCtrl`.

- [ ] Step 1: Write `aead.v2.test.ts` against `sig.json`, `data.json` and `ctrl.json`: the three AAD strings are
  `beam/v2/{sig,ctrl,data}`; `rvId` is exactly 16 bytes and a shorter one throws; `dirTag` is 1 for L→H; and
  **`sealSig` rejects a `KeySchedule` whose `schedule` is not the expected one** with
  `ProtocolError('wrong_schedule')`, so installing the wrong schedule cannot surface as a generic
  `auth_failed`.
- [ ] Step 2: Run → fails. Step 3: Implement. Step 4: PASS; `make verify`.
- [ ] Step 5: Commit `engine: beam/v2 AEAD framing (ENG2-AEAD)`.

- [ ] **ENG2-WORKER-RPC** The crypto worker's new `init`

**Files:** Modify `web/src/workers/crypto.worker.ts`. Test: `web/src/workers/crypto.worker.v2.test.ts`.
**Interfaces:** `init({ side: 'L' | 'H', schedule, saltKey, th, proto, build })` — `role`, `kLink` and `slotId`
are gone.

- [ ] Step 1: Write the test: `init` accepts the new shape, rejects the old one, and never returns key
  material to the main thread. Step 2: fails. Step 3: implement. Step 4: PASS.
- [ ] Step 5: Commit `workers: beam/v2 crypto worker init (ENG2-WORKER-RPC)`.

### Identity

- [ ] **ID-KEYS** The static identity key and the display seed

**Files:** Create `web/src/identity/keys.ts`. Test: `web/src/identity/keys.test.ts`.
**Interfaces:** `ensureIdentity(store): Promise<{ pkI: Uint8Array, privI: CryptoKey, seed: Uint8Array }>`,
`deviceClass(): 'phone' | 'tablet' | 'computer'`.

- [ ] Step 1: Write the test: the key pair is generated non-extractable and `exportKey('pkcs8')` on the private
  rejects; a second call returns the same `pkI`; `deviceClass` derives from viewport and pointer media queries
  and **never** reads the user-agent.
- [ ] Step 2: fails. Step 3: implement. Step 4: PASS.
- [ ] Step 5: Commit `identity: static key, display seed, device class (ID-KEYS)`.

- [ ] **ID-STORE** The IndexedDB identity and pair store

**Files:** Create `web/src/identity/store.ts`. Test: `web/src/identity/store.test.ts`,
`web/src/identity/singleTab.test.ts`, `web/src/identity/evicted.test.ts`.
**Interfaces:** `openStore(): Promise<Store>` with `getIdentity`, `putIdentity`, `listPairs`, `getPair`,
`putPair`, `deletePair`, `deleteAllPairs`, `bumpLastSeen`; database `beam` v1 with `identity`, `pairs`, `meta`.

- [ ] Step 1: Write `store.test.ts`: a pair round-trips with its `pairSecret` as a non-extractable `CryptoKey`
  and the peer's `dk` likewise; `dk_self` round-trips as **exportable**, because rotation re-pushes it; a
  version mismatch wipes and re-identifies rather than throwing.
- [ ] Step 2: Write `singleTab.test.ts` (Review Focus 4): a second tab fails to take the Web Lock and reports
  `another_tab`, so two tabs of one profile cannot both hold a doorbell.
- [ ] Step 3: Write `evicted.test.ts` (Review Focus 5): a store that starts populated and returns empty on the
  next read yields the zero-paired state with no unhandled rejection.
- [ ] Step 4: fails. Step 5: implement; request `navigator.storage.persist()` on first pairing. Step 6: PASS.
- [ ] Step 7: Commit `identity: indexeddb identity and pair store (ID-STORE)`.

- [ ] **ID-HANDLE** The two-word handle

**Files:** Create `web/src/identity/handle.ts`, `web/src/identity/words.ts`. Test:
`web/src/identity/handle.test.ts`.
**Interfaces:** `handleFromSeed(seed: Uint8Array): string`.

- [ ] Step 1: Write the test: two 2048-word ASCII lists, no proper nouns, screened against a profanity list;
  the same seed always gives the same handle; 22 bits of spread over 100,000 seeds with no duplicate pair of
  words appearing more often than chance.
- [ ] Step 2: fails. Step 3: implement. Step 4: PASS.
- [ ] Step 5: Commit `identity: two-word handles (ID-HANDLE)`.

### Pairing

- [ ] **PAIR-TRANSCRIPT** The pairing flow over a rendezvous

**Files:** Create `web/src/pairing/transcript.ts`. Test: `web/src/pairing/transcript.test.ts`. Depends:
ENG2-HANDSHAKE, ID-KEYS.
**Interfaces:** `runPairing(channel, deps): Promise<PairingResult>` with
`PairingResult = { sas, awaitCheck(ok: boolean), stored? }`.

- [ ] Step 1: Write the test over the existing loopback harness: two peers complete rounds 1 and 2, **both
  confirmation tags verify before the SAS is exposed**, and nothing is stored until `awaitCheck(true)`.
- [ ] Step 2: Add the negative tests: a dropped confirmation leaves nothing stored on either side; a tampered
  round-2 frame fails the tags; `awaitCheck(false)` stores nothing and burns the rendezvous.
- [ ] Step 3: fails. Step 4: implement. `dk_self` is exchanged only after `awaitCheck(true)`. Step 5: PASS.
- [ ] Step 6: Commit `pairing: two-round pairing transcript (PAIR-TRANSCRIPT)`.

- [ ] **PAIR-CANDIDATES** The picker's candidate generator

**Files:** Create `web/src/pairing/candidates.ts`. Test: `web/src/pairing/candidates.test.ts`.
**Interfaces:** `candidatesFor(trueSymbol: number, rng): { symbols: number[], trueIndex: number }`.

- [ ] Step 1: Write the test (Review Focus 2), over 10,000 generated steps: exactly `pair.candidates` symbols,
  all **distinct from one another**, the true symbol **always present**, and `trueIndex` uniform within
  sampling error. Include a SAS that repeats a symbol and assert the generator does **not** exclude symbols
  used in earlier steps — doing so makes the true symbol absent and sends an honest user to "It's not here".
- [ ] Step 2: fails. Step 3: implement. Step 4: PASS.
- [ ] Step 5: Commit `pairing: picker candidate generation (PAIR-CANDIDATES)`.

- [ ] **PAIR-MACHINE** The ceremony state machine and the attempt budget

**Files:** Create `web/src/pairing/machine.ts`, `web/src/pairing/budget.ts`. Test:
`web/src/pairing/machine.test.ts`, `web/src/pairing/budget.test.ts`.
**Interfaces:** A pure reducer `pairingReducer(state, event)` over
`idle | showing | scanning | picking(n) | checking | paired | mismatch`, plus
`canStartCeremony(meta, now): boolean`.

- [ ] Step 1: Write `machine.test.ts`: **no per-position validation** — the reducer accepts five taps and
  compares once, so there is no oracle; positions 1–4 are editable with Back; the fifth tap commits; a wrong
  set or "It's not here" goes to `mismatch`, stores nothing and **burns the rendezvous**, with no retry
  transition from `mismatch`.
- [ ] Step 2: Write `budget.test.ts`: one ceremony per rendezvous code; `budget.ceremonyPerHour` and
  `ceremonyPerDay` per responding device regardless of peer; **no per-`pk_i` counter**, since at first contact
  `pk_i` is ephemeral and attacker-chosen so such a counter resets every attempt.
- [ ] Step 3: fails. Step 4: implement. Step 5: PASS.
- [ ] Step 6: Commit `pairing: ceremony machine and attempt budget (PAIR-MACHINE)`.

- [ ] **PAIR-QR** The QR payload, shown and parsed

**Files:** Create `web/src/pairing/qr.ts`. Test: `web/src/pairing/qr.test.ts`.
**Interfaces:** `encodePairQr({ rvId, hash }): string`, `classifyQr(text, expected): 'ignore' | 'other' | 'mismatch' | 'match'`.

- [ ] Step 1: Write the test for the three-case taxonomy: a non-Beam QR → `ignore`; a Beam QR for another
  rendezvous → `other`; a Beam QR for this rendezvous with the wrong hash → `mismatch`; the right hash →
  `match`. Payload is exactly `beam2:<rvId>:<hash>` and carries nothing else.
- [ ] Step 2: fails. Step 3: implement; `uqr` stays behind the existing dynamic import in `QRCode.svelte`.
- [ ] Step 4: PASS. Step 5: Commit `pairing: qr payload and classification (PAIR-QR)`.

- [ ] **PAIR-SCAN** The camera path

**Files:** Create `web/src/pairing/scan.ts`. Test: `web/src/pairing/scan.test.ts`,
`web/src/pairing/scan.denied.test.ts`, `web/src/pairing/decode.test.ts`.
**Interfaces:** `startScan(video, onResult, deps): () => void` (the return value stops the tracks).

- [ ] Step 1: Write `decode.test.ts`: the jsQR wrapper decodes a fixture PNG — this is what covers the decoder
  on Firefox and WebKit, where a fake camera stream is unavailable.
- [ ] Step 2: Write `scan.denied.test.ts` (Review Focus 3): a `NotAllowedError` from `getUserMedia` reports
  `camera_unavailable`, enters picker step 1, and **leaves the rendezvous claimable** — only a mismatch, an
  "It's not here" and an expiry burn it.
- [ ] Step 3: Write `scan.test.ts`: tracks are stopped on unmount, on cancel and on success; decoding runs at 4
  fps on a 320 px downscale, not per frame at full resolution.
- [ ] Step 4: fails. Step 5: implement with `jsqr` **lazy-imported**, `facingMode: 'environment'`, and no
  `BarcodeDetector` (Chromium-only; jsQR decodes on iOS Safari). Step 6: PASS.
- [ ] Step 7: Commit `pairing: camera scan path (PAIR-SCAN)`.

### Net and flows

- [ ] **NET2-SIGNAL** `SignallingClient` for the new name spaces

**Files:** Modify `web/src/net/signalling.ts`. Delete `web/src/net/api.ts`. Test:
`web/src/net/signalling.v2.test.ts`, `web/src/net/signalling.reconnect.test.ts`.
**Interfaces:** `connect({ space: 'dev' | 'code' | 'pair' | 'room', name, deps })`, the roster push with
per-member `lastSeen`, and the ported resume-token and socket-replacement rules.

- [ ] Step 1: Write `signalling.v2.test.ts`: the join envelope; the server's `{epoch, serverTimeMs}` consumed
  and `Date.now()` never used for a derivation; the close-code contract (`4008`, `1008`, `1009`, `1012`); the
  12,288-byte `d` cap; resume-token socket replacement.
- [ ] Step 2: Write `signalling.reconnect.test.ts`: reconnects use **jittered** exponential backoff, because a
  Cloudflare code release disconnects every client at once and an unjittered retry is a self-inflicted
  thundering herd against a daily counter.
- [ ] Step 3: fails. Step 4: implement; keepalive at `P.signalling.keepaliveMs`. Step 5: PASS.
- [ ] Step 6: Commit `net: signalling for rooms, doorbells and rendezvous (NET2-SIGNAL)`.

- [ ] **NET2-PEER** Direct ICE only, with bring-your-own-TURN

**Files:** Modify `web/src/net/peer.ts`. Test: `web/src/net/peer.v2.test.ts`.
**Interfaces:** `createPeer({ iceServers })` where `iceServers` is STUN plus any user-supplied TURN.

- [ ] Step 1: Write the test: no TURN is minted or requested; a failed ICE gathering surfaces
  `no_direct_path`; a user-supplied TURN URL is used when present and never logged.
- [ ] Step 2: fails. Step 3: implement; delete the TURN fallback timer and its params. Step 4: PASS.
- [ ] Step 5: Commit `net: direct ice with optional byo relay (NET2-PEER)`.

- [ ] **FLOW-PAIR** The sender and receiver reducers, rewritten

**Files:** Rewrite `web/src/flows/sender.ts`, `web/src/flows/receiver.ts`,
`web/src/flows/{sender,receiver}.svelte.ts`. Test: `web/src/flows/sender.v2.test.ts`,
`web/src/flows/receiver.v2.test.ts`.
**Interfaces:** Sender phases `home → picking → ringing → signalling → transferring → done`; receiver phases
`idle → invited → accepting → transferring → done`. The v1 slot- and link-shaped phases are gone.

- [ ] Step 1: Write both test files covering every transition, including: a send to a pair with no reachable
  peer goes `ringing → no_direct_path` rather than hanging; a declined invitation is terminal; an auto-accept
  pair skips `invited`.
- [ ] Step 2: fails. Step 3: implement. This is a rewrite of both machines and roughly 80 transition tests, not
  a prepended stage. Step 4: PASS.
- [ ] Step 5: Commit `flows: v2 sender and receiver state machines (FLOW-PAIR)`.

### M1 UI and exit

- [ ] **UI-SHELL2** Shell, home rows and the zero-paired state

**Files:** Modify `web/src/ui/Shell.svelte`. Create `web/src/ui/DeviceRow.svelte`,
`web/src/ui/screens/Home.svelte`. Delete `web/src/ui/LoginForm.svelte`. Test: `web/src/ui/deviceRow.test.ts`.
**Interfaces:** Consumes the `screens.md` rows MC-SCREENS added.

- [ ] Step 1: Write `deviceRow.test.ts`: a row renders name, the single meta line `phone · 3 Nov` and a state
  word; it carries **no track and no node**; its accessible name includes the handle and class; the nickname
  replaces the handle when present.
- [ ] Step 2: fails. Step 3: implement. Rows are `<ul role="list">` of `<li><button>`. Headings sentence case.
  The header's right side is a ghost compact button, 36 px on fine pointers and **48 px on coarse**.
- [ ] Step 4: Implement the zero-paired state per design §8: no "Your devices" heading over nothing, a focused
  `h1.t-stage` with its lead as `aria-describedby`, **"Choose files" absent** and "Show a code" primary, and
  exactly one dry touch.
- [ ] Step 5: Screenshot against the prototype; `make e2e` for the affected flows. Commit
  `ui: shell, device rows and the empty home (UI-SHELL2)`.

- [ ] **UI-CEREMONY** Show-a-code, code entry, scan and picker screens

**Files:** Create `web/src/ui/screens/{ShowCode,EnterCode,Scan,Pick,Mismatch,Paired}.svelte`. Modify
`web/src/ui/CodeEmoji.svelte`. Test: `web/src/ui/pick.test.ts`, `web/e2e/pair-picker.spec.ts`.

- [ ] Step 1: Write `pick.test.ts`: the 4 × 2 grid of 64 × 104 px buttons fits 303 px of inner width; each
  candidate's accessible name is its spoken name from `spec/emoji-names.json`; names render at 14 px; focus
  moves to each step's `<h1 tabindex="-1">` with **no `aria-live`**; Tab order is the eight then Back then the
  escape; no arrow-key grid and no roving tabindex.
- [ ] Step 2: One initiator screen shows the QR **and** the five symbols with names, permanently — it does not
  need to know which path the answerer chose, so there is no negotiation message and no branch in the sender's
  machine.
- [ ] Step 3: The scan screen is an **explanation first**: `getUserMedia` is called from a 48 px "Use the
  camera" press, never cold, because a denial is sticky per origin and a cold prompt would permanently remove
  the primary path. Static corner frame, no sweeping reticle.
- [ ] Step 4: fails → implement → PASS. All copy by key from `copy.md`; no inline strings.
- [ ] Step 5: `web/e2e/pair-picker.spec.ts` runs on all three projects. Commit
  `ui: pairing ceremony screens (UI-CEREMONY)`.

- [ ] **E2E2-SLICE** The M1 exit: two contexts pair by code and move a file

**Files:** Create `web/e2e/pair-and-send.spec.ts`, `web/e2e/pair-scan.spec.ts`.

- [ ] Step 1: Two browser contexts against `wrangler dev`: one shows a code, the other enters it, the picker
  completes, a 64 MiB file transfers and the bytes match.
- [ ] Step 2: `pair-scan.spec.ts` drives the camera with `--use-file-for-fake-video-capture` and is
  **Chromium-only**, `test.skip` on Firefox and WebKit with the reason stated — they have no fake-camera
  equivalent. Stated here because otherwise it surfaces as a CI failure that looks like a bug.
- [ ] Step 3: Assert no CSP violation and a clean axe run on every new screen.
- [ ] Step 4: `make verify` and `make e2e` green. Commit `e2e: pair by code and send (E2E2-SLICE)`.

---

## Milestone M2: the network screen

**Deliverable: two devices on one network see each other inside a window and pair with no code.**

- [ ] **DO-ROOM** `RoomDO`: presence, roster pushes, cap

**Files:** Create `worker/room.ts`. Test: `worker/room.test.ts`, `worker/room.cap.test.ts`.
**Interfaces:** Produces the `RoomDO` class and the roster frame
`{ members: [{ connId, pkE, handle, deviceClass, lastSeen }] }`.

- [ ] Step 1: Write `room.test.ts`: a join broadcasts a roster to every member within one event; **every
  roster push carries each member's `lastSeen`** from `getWebSocketAutoResponseTimestamp`, because a client
  sees no timestamps otherwise and cannot age its own view; a close removes the member; the object **writes no
  rows** and survives `evictDurableObject`.
- [ ] Step 2: Write `room.cap.test.ts`: above `room.memberCap` the roster returns the most recent joiners and
  says so. **No find-by-handle** — it is a handle-enumeration oracle answering "is this handle on this NAT?"
  for anyone inside a window.
- [ ] Step 3: fails. Step 4: implement; no timers, so staleness is only ever read on a real event.
- [ ] Step 5: PASS; `make verify`. Commit `worker: room presence and roster (DO-ROOM)`.

- [ ] **W-ROOM-NAME** The room name derivation

**Files:** Modify `worker/ws.ts`. Create `worker/roomName.ts`. Test: `worker/roomName.test.ts`.
**Interfaces:** `roomName(secret, epoch, ip64): string`.

- [ ] Step 1: Write the test: the name is `HMAC(SECRET, u64be(epoch) || ip64)` truncated to 16 bytes, so an
  object name is never an IP; two devices sharing a /64 get the same name; a device accepts epoch `e` **and
  `e−1`**, so a rotation does not tear every room at once.
- [ ] Step 2: fails. Step 3: implement. **One static Workers secret, never rotated** — the epoch inside the
  HMAC input does the rotating. No cron, no secret object, no Durable Object on the hot path of an upgrade.
- [ ] Step 4: PASS. Commit `worker: room name derivation (W-ROOM-NAME)`.

- [ ] **DISC-WINDOW** The ten-minute visibility window

**Files:** Create `web/src/discovery/window.ts`, `web/src/discovery/window.svelte.ts`. Test:
`web/src/discovery/window.test.ts`.
**Interfaces:** `windowReducer(state, event)` over `closed | open(expiresAt) | paused`.

- [ ] Step 1: Write the test: **the window gates only being listed, never reading the list** — a closed window
  still renders other members. A pending pair request pauses the countdown; anything in flight finishes;
  expiry while idle closes cleanly.
- [ ] Step 2: fails. Step 3: implement; the countdown is `mm:ss` per `copy.md`.
- [ ] Step 4: PASS. Commit `discovery: visibility window (DISC-WINDOW)`.

- [ ] **DISC-PRESENCE** The presence reducer

**Files:** Create `web/src/discovery/presence.ts`, `web/src/discovery/presence.svelte.ts`. Test:
`web/src/discovery/presence.test.ts`.
**Interfaces:** `presenceReducer(state, event)`, `isStale(member, now, keepaliveMs)`.

- [ ] Step 1: Write the test: members age locally against the pushed `lastSeen`; a member older than two
  keepalives is stale rather than listed as present; a duplicate handle in the roster makes **neither member
  actionable** until one regenerates — the only control against an attacker who copies a handle and then pairs
  honestly, since the transcript binding stops alteration but not copying.
- [ ] Step 2: fails. Step 3: implement. Step 4: PASS.
- [ ] Step 5: Commit `discovery: presence reducer and staleness (DISC-PRESENCE)`.

- [ ] **UI-NETWORK** The network screen

**Files:** Create `web/src/ui/screens/Network.svelte`. Test: `web/e2e/network.spec.ts`.

- [ ] Step 1: Implement per the `screens.md` rows: the closed state has **a real control** (the first screen a
  user reaches for this feature cannot be an affordance-free list), the open state shows the `mm:ss` countdown
  and Stop, and the over-cap state names the limit with a way forward.
- [ ] Step 2: Implement the empty-but-paired-elsewhere state — the network list empty while paired devices are
  reachable, said in one sentence with the code as the way forward. This is the first failure a normal user
  hits, because "we're on the same Wi-Fi" makes an empty list read as a broken app.
- [ ] Step 3: `network.spec.ts` with an injected IP source drives two contexts into one room.
- [ ] Step 4: Screenshot; axe. Commit `ui: network screen and visibility window (UI-NETWORK)`.

- [ ] **UI-REQUEST** The incoming pair request

**Files:** Create `web/src/ui/PairRequest.svelte`. Test: `web/src/ui/pairRequest.test.ts`.

- [ ] Step 1: Write the test: a native `<dialog role="alertdialog">`; **initial focus on the title and Esc
  declines**, so Enter on a surprise dialog cannot pair a stranger; the title states the act and the handle
  sits in a meta line; one pending request at a time.
- [ ] Step 2: fails. Step 3: implement — it is a dialog and not a screen, because a window persists and a
  request can land while the user is on home or mid-file-picking. Step 4: PASS.
- [ ] Step 5: Commit `ui: incoming pair request dialog (UI-REQUEST)`.

---

## Milestone M3: reach anywhere

**Deliverable: a paired device is reachable from another network, at two sockets per device.**

- [ ] **DK-EXCHANGE** The doorbell secret

**Files:** Create `web/src/pairing/doorbell.ts`. Modify `web/src/pairing/transcript.ts`. Test:
`web/src/pairing/doorbell.test.ts`.
**Interfaces:** `deriveDevId(dkSelf, epoch)`, `sealDk(ks, dkSelf)`, `openDk(ks, frame)`.

- [ ] Step 1: Write the test: `dk_self` is 32 random bytes exchanged **only after the human check succeeds**;
  `devId_t = HMAC(dk_self, "beam/v2/dev" || u64be(epoch))[0..15]`; a peer's stored `dk` is a non-extractable
  HMAC key while `dk_self` stays **exportable**, because rotation re-pushes it — and that makes it the one
  persistent secret same-origin script can exfiltrate, recoverable by rotation.
- [ ] Step 2: fails. Step 3: implement. Step 4: PASS.
- [ ] Step 5: Commit `pairing: doorbell secret exchange (DK-EXCHANGE)`.

- [ ] **KNOCK** The knock frame and its verification

**Files:** Create `web/src/pairing/knock.ts`. Test: `web/src/pairing/knock.test.ts`,
`web/src/pairing/knock.replay.test.ts`.
**Interfaces:** `buildKnock(pair, slot, ts)`, `verifyKnock(frame, pairs, slot)` returning the matched pair or
`null`.

- [ ] Step 1: Write `knock.test.ts`: the frame is
  `knockTag || rvId || u64be(ts) || nonce16 || HMAC(kKnock, …)`; `knockTag` rotates every
  `pair.knockSlotMs` with ±1 slot accepted and the receiver precomputes one map per slot, so the lookup is
  O(1) rather than a trial against every pair; **the responder recomputes `rvId` from `nonce16` and
  `pairSecret` and aborts on mismatch** rather than trusting the field, which stops a paired-but-malicious
  ringer naming an arbitrary object or handing one name to two victims.
- [ ] Step 2: Write `knock.replay.test.ts`: a repeated `nonce16` is refused; the dedupe store is per pair and
  **survives a reload**; a `ts` outside ±1 slot is refused; `pair:` objects are capped per pair per slot,
  because a replayed knock costs an object and a wake against the daily counter.
- [ ] Step 3: Assert that **no ICE gathering, no UI and no sealed-channel setup happens before verification** —
  otherwise a knock makes the browser emit its candidate addresses to a stranger.
- [ ] Step 4: Assert a knock for a forgotten pair fails at the `knockTag` lookup. That is what makes Forget
  revoke ringing immediately, which is why a slow rotation cadence is correct rather than a compromise.
- [ ] Step 5: fails → implement → PASS. Commit `pairing: knock frame and verification (KNOCK)`.

- [ ] **DO-RV-DEV** The `dev:` and `pair:` name spaces

**Files:** Modify `worker/rendezvous.ts`. Test: `worker/rendezvous.dev.test.ts`.

- [ ] Step 1: Write the test: a `dev:` socket may send **exactly one** fixed-size knock frame and is then
  closed — an ICE and streaming control, **not** a quota control, since it leaves wakes per object unbounded
  and the path-keyed rate-limit rule is what bounds those.
- [ ] Step 2: Assert a knock is relayed to **every** attached socket, with a cap on attachments and on relayed
  knocks per object per slot. Relaying only to the longest-attached socket would hand the race to a squatter,
  who attaches the instant the epoch turns while the device re-attaches at a jittered offset — turning an
  accepted information leak into a denial of service.
- [ ] Step 3: Assert an honest listener sends no frames at all, because keepalives are auto-responses that
  never reach `webSocketMessage`. Without that, a builder ships a listener that closes itself at 45 seconds.
- [ ] Step 4: Assert the `pair:` name space relays SDP and ICE and that a `pair:` name cannot collide with a
  `dev:` or `code:` name.
- [ ] Step 5: fails → implement → PASS. Commit `worker: doorbell and signalling rendezvous (DO-RV-DEV)`.

- [ ] **DK-ROTATE** Rotation, jitter and Rotate now

**Files:** Modify `web/src/pairing/doorbell.ts`. Create `web/src/identity/rotate.ts`. Test:
`web/src/identity/rotate.test.ts`.
**Interfaces:** `shouldRotate(meta, epoch)`, `rotateDk(store, deps)`, `reattachOffset(dkSelf, overlapMs)`.

- [ ] Step 1: Write the test: rotation fires every `pair.dkRotateEpochs`, **not on Forget** — tying it to
  Forget would require delivering a fresh secret to N−1 peers inside one grace epoch, and a phone awake at
  night with a laptop awake by day are never both online, so one Forget would silently orphan an unrelated
  pairing.
- [ ] Step 2: Assert the device **keeps serving epoch `e−1` until its jittered re-attach**, so there is no
  window in which it is absent; and that `reattachOffset` derives from `dk_self` so it is stable per device and
  spread across the overlap rather than moving every device in the world at one instant.
- [ ] Step 3: Assert Forget marks a peer for exclusion from the next rotation, and that **Rotate now** runs the
  same path immediately — needed because a Forget is usually prompted by the behaviour the squat residual
  describes, and 30 epochs of retained capability is too long to be the only option.
- [ ] Step 4: fails → implement → PASS. Commit `identity: doorbell rotation and jitter (DK-ROTATE)`.

- [ ] **UI-PAIRED** The paired list, ringing and last-seen

**Files:** Modify `web/src/ui/screens/Home.svelte`, `web/src/ui/DeviceRow.svelte`. Create
`web/src/ui/format/date.ts`. Test: `web/src/ui/format/date.test.ts`, `web/e2e/remote.spec.ts`.

- [ ] Step 1: Write `date.test.ts` against the new `copy.md` format row: day plus abbreviated month, "today"
  and "yesterday" for the last two days, tabular numerals.
- [ ] Step 2: Implement send-time liveness: tapping a paired row goes "Ringing…" then online or timeout.
  **Nothing polls** — observing a doorbell means connecting to it, so a 12-pair list with live presence would
  open 13 sockets and hand the server a live read of the pair graph.
- [ ] Step 3: A pair not seen for seven days shows its last-seen date rather than "offline", so the list stops
  claiming reachability it cannot check.
- [ ] Step 4: `remote.spec.ts` drives two contexts with different injected IPs through a doorbell ring and a
  transfer.
- [ ] Step 5: Commit `ui: paired devices, ringing and last seen (UI-PAIRED)`.

---

## Milestone M4: the edges

- [ ] **UI-SETTINGS** Settings and the trust surface

**Files:** Create `web/src/ui/screens/Settings.svelte`. Test: `web/e2e/settings.spec.ts`.

- [ ] Step 1: Handle with regenerate; paired devices with last-used dates and auto-accept state; per-pair
  Forget; Forget all; Rotate now; the BYO-TURN field; the capability summary; a plain statement of what the
  service can see.
- [ ] Step 2: The capability summary lives **here**, not in front of the product — a wall of caveats between a
  user and their first transfer contradicts both "one statement per screen" and v1's rule that each failure
  gets its own screen with a way forward.
- [ ] Step 3: Commit `ui: settings and trust surface (UI-SETTINGS)`.

- [ ] **AUTO-ACCEPT** The scoped auto-accept grant

**Files:** Create `web/src/sinks/autoAccept.ts`. Modify `web/src/sinks/select.ts`,
`web/src/flows/receiver.ts`. Test: `web/src/sinks/autoAccept.test.ts`.
**Interfaces:** `grantAutoAccept(pairId, dirHandle)`, `resolveDestination(pairId)`, `isGranted(pairId, now)`.

- [ ] Step 1: Write the test: writes land in a **Beam-created subdirectory**, never a user-picked root; a name
  collision takes a suffix and **never overwrites**; per-file and per-day caps are enforced; the grant expires
  after 30 days and is **renewed by any successful auto-accepted arrival** — renewing on an *interactive*
  accept can never fire, since an auto-accept pair has none by definition.
- [ ] Step 2: Assert **no extension or dotfile filter**. A write-time refusal would either silently drop a file
  the sender was told was sent or fail the whole transfer near the end for a reason the sender never consented
  to, and v1's engine treats a write failure as fatal. It is also theatre: it misses `.zip`, `.dmg`, `.pkg`.
- [ ] Step 3: Assert a doorbell re-key **does not** revoke auto-accept — it is a local destination permission
  scoped to the pair identity, not to the reachability key, or forgetting an old laptop would make your phone
  start asking again with no discoverable cause.
- [ ] Step 4: Assert that where no directory picker exists the grant is unavailable and the pair row says so,
  and that a persistent visible record of auto-accepted arrivals is written.
- [ ] Step 5: fails → implement → PASS. Commit `sinks: scoped auto-accept destination (AUTO-ACCEPT)`.

- [ ] **AUTO-ACCEPT-UI** Offering and revoking the grant

**Files:** Modify `web/src/ui/screens/Done.svelte`, `web/src/ui/screens/Settings.svelte`. Test:
`web/e2e/auto-accept.spec.ts`.

- [ ] Step 1: The offer appears **after the first successful transfer**, on the done screen, only where a
  directory handle was granted — never during the ceremony, where the user is being rushed through a security
  check.
- [ ] Step 2: Settings shows the expiry as a date and allows revoke. All copy by key; §8 quotes nothing inline.
- [ ] Step 3: Chromium-only e2e, `test.skip` elsewhere with the reason: Safari desktop and iOS have no
  directory picker and Chrome Android none, so the goal measure is desktop Chromium.
- [ ] Step 4: Commit `ui: auto-accept offer and revoke (AUTO-ACCEPT-UI)`.

- [ ] **UI-CAPACITY** Both capacity states and the kill switch

**Files:** Create `web/src/ui/screens/Capacity.svelte`. Modify `worker/ws.ts`. Test:
`web/e2e/capacity.spec.ts`, `worker/ws.capacity.test.ts`.

- [ ] Step 1: Write `ws.capacity.test.ts`: over a **Durable Object** limit the Worker still runs and the stub
  call throws, so the handler catches it and returns a distinct status plus a machine-readable code
  (`at_capacity_objects`). Over the **Worker's** daily requests the Worker does not run at all, assets keep
  serving, and the client reads a failed upgrade as `at_capacity_worker`.
- [ ] Step 2: `capacity.spec.ts` blocks `/ws` and asserts the screen for each. Two states, two tests: duration
  binds first, so a single test would pass while the real failure showed a generic error.
- [ ] Step 3: Implement the manual kill switch — an owner-flipped env var or KV flag that disables discovery
  while leaving transfers working. **Not** an automatic budget guard: there is no runtime API for remaining
  account quota, and the GraphQL Analytics API needs a token, an outbound `fetch` (banned in the DO tree), is
  capped at 300 queries per 5 minutes and lags real usage.
- [ ] Step 4: Commit `ui: capacity states and discovery kill switch (UI-CAPACITY)`.

- [ ] **TRUST-HYGIENE** Duplicate devices and zombie pairs

**Files:** Modify `web/src/ui/screens/Home.svelte`, `web/src/identity/store.ts`. Test:
`web/src/identity/hygiene.test.ts`.

- [ ] Step 1: Write the test: a successful pair whose nickname collides gives the nickname to the new row and
  offers the old one for Forget inline. A recovered browser has a **new** static key, so a peer cannot tell it
  is the same device and every recovery would otherwise leave a dead row beside the live one.
- [ ] Step 2: A ring that fails for seven days offers Forget on the peer's side, rather than showing "offline"
  forever — a lost device leaves a zombie row on every peer and nobody is told.
- [ ] Step 3: fails → implement → PASS. Commit `identity: duplicate and zombie pair hygiene (TRUST-HYGIENE)`.

- [ ] **UI-DRAG** Drag anywhere

**Files:** Modify `web/src/ui/DeviceRow.svelte`, `web/src/ui/screens/Home.svelte`. Test:
`web/e2e/drag.spec.ts`.

- [ ] Step 1: On drag-over a row takes a `--b-beam-tint` background over `--b-dur-fast` and **keeps its
  height** — `motion.md` §3 permits `transform` and `opacity` only, and fifteen rows each growing 8 px would
  shift the list 120 px mid-drag.
- [ ] Step 2: The row is the drop target, which is what makes drag-to-send work at 375 px where v1's drop zone
  does not exist.
- [ ] Step 3: Commit `ui: drag a file onto a device row (UI-DRAG)`.

- [ ] **A11Y-V2** The accessibility sweep

**Files:** Create `web/e2e/axe-v2.spec.ts`. Test: every new screen.

- [ ] Step 1: axe on all ~22 screens with no violations. Keyboard path through the picker, the network screen
  and Settings with no trap and visible focus throughout.
- [ ] Step 2: Assert 2.5.8 clearance on the candidate grid and the row list on a 375 px viewport, and that no
  touch target is under 44 px.
- [ ] Step 3: Reduced-motion run: nothing animates but the header beam.
- [ ] Step 4: Commit `e2e: accessibility sweep for v2 screens (A11Y-V2)`.

- [ ] **OPS-DEPLOY2** Deployment, rollback and observability (owner)

**Files:** Create `docs/ops/worker.md`, `.github/workflows/deploy.yml`.

- [ ] Step 1: Preview and production environments; the static room secret as a Workers secret; both DO classes
  under `new_sqlite_classes`.
- [ ] Step 2: Write the rollback story, which is the real risk: a Worker deploy is instant and global, so a bad
  pair-store schema change breaks every stored pairing in every browser at once with no server-side data to
  repair from. Versioned IndexedDB with forward-compatible reads, and re-pairing as the manual escape hatch.
- [ ] Step 3: Decide and document observability with analytics declined: Workers Logs, Tail Workers and DO
  metrics are not analytics. Which are on, retention, and how the owner learns discovery is failing for real
  users.
- [ ] Step 4: Commit `ops: worker deployment and rollback (OPS-DEPLOY2)`.

- [ ] **LEGAL** Licence, terms, privacy and the abuse contact (owner)

**Files:** Create `LICENSE`, `web/src/ui/screens/About.svelte`.

- [ ] Step 1: Add the repo `LICENSE` (none exists). Write terms and a privacy statement — design §5's
  "what the server sees" table is its honest draft.
- [ ] Step 2: The abuse contact design §15 q2 settles, and attribution for the three bundled Fontsource
  families and the four runtime dependencies.
- [ ] Step 3: Commit `docs: licence, terms and about page (LEGAL)`.

- [ ] **M2-EXIT** Release gate (owner)

- [ ] Step 1: `make verify`, `make e2e` on all three projects, and the bench procedure from `bench/`.
- [ ] Step 2: Re-verify the three dated platform claims: the free-plan limits, the current WebKit storage
  behaviour, and the local `CF-Connecting-IP` behaviour of the installed `wrangler`.
- [ ] Step 3: Walk the manual device checklist on a real iPhone and a real Android phone, including the picker
  path over a phone call and a screen-reader run of one ceremony.
- [ ] Step 4: Owner decides design §15 q4 (a TURN budget) from `bench/ice-no-turn.md`, and q5 (the free-plan
  kill switch) from `docs/m0-v2-results.md`.
