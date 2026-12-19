# Open for all: plan

Design: `docs/superpowers/specs/2026-12-19-open-for-all-design.md`. Read it first.
Written by Claude on 2026-12-19. Nothing here has been run yet.

## Before starting

1. The session must run with `BEAMAPP_ALLOW_SPEC_EDIT=1`. Without it the edit hook blocks nearly every file
   below. Check with `printenv BEAMAPP_ALLOW_SPEC_EDIT`. If it is empty, stop and tell the owner.
2. With the variable set, `make gate` prints `WARN protection check OFF` and does not compare protected files
   with the `contract-baseline` tag. That is expected until the owner retags (last section).
3. Work on a branch `open-for-all`. One commit per task, after `make verify` is green.
4. Rule for every protected test edited here: change only the assertions that pinned the owner gate, or the
   setup that signed in. Every other assertion stays byte for byte. A reviewer diffs each one.

Each task registers itself in `docs/plan/implementation-plan.md` and `docs/plan/tasks.json` in its own
commit, as the comment at the top of `tasks.json` requires.

## Task 1: OPEN-SEND, anyone can create a link

The smallest shippable slice. Login and invites still exist after it; they just guard nothing.

Spec first:
- `docs/adr/0013-open-sending.md` (new): the decision, the three approaches, the accepted risks from the
  design doc. Add it to `docs/adr/README.md`. In `0004-subdomain-with-guests.md` change only the status line
  to "accepted, amended by ADR-0013".
- `docs/spec/server.md` 2: `POST /api/slots` row, Auth becomes `none`, errors lose 401 and 403; the rate-limit
  row loses "with an invite also…".
- `docs/spec/security.md`: T12 control list starts "per-IP and global slot caps; create rate limit" in place
  of "owner gate; single-use invites"; section 6 first bullet becomes "Sending is open to anyone
  (ADR-0013)."; the response bullet loses "revoke the invite".
- `docs/design/screens.md` 4 and `docs/design/copy.md` 6: remove `visitor-home` and `visitor.*`.
- `design/prototype/index.html`: remove the visitor screen; `/` shows send home.

Tests (new file `server/internal/httpapi/httpapi_open_test.go`, owned by OPEN-SEND):
- `POST /api/slots` with no cookie and no `Authorization` answers 201 with `slotId`, `senderToken`,
  `expiresAt`.
- The same with `Authorization: Invite <anything>` answers 201 (the header is ignored).
- The sixth open slot from one IP answers 429 `too_many_slots`; request 11 in a minute answers 429
  `rate_limited`; a cross-origin `POST` answers 403 `bad_origin`.

Run them and see the first two fail. Then:
- `httpapi.go` `createSlot`: delete the `if !a.isOwner(r) { … }` block and the `guest, inviteID` locals; call
  `a.Store.Create(ip, false, "")`.
- `App.svelte`: `sending` is `!gallery && route.name === 'home'`; drop the `Visitor` import and branch and
  the `owner.check()` call for `home`. Delete `web/src/ui/screens/Visitor.svelte` and its gallery entry.
- Protected tests that pinned the gate: `httpapi_test.go` lines 193 and 217 to 218 and
  `httpapi_body_test.go` `TestGarbageInviteIs401BeforeCapacity` (now covered by the new file: delete those
  assertions); `web/e2e/owner.spec.ts` visitor cases (the `/` heading is `send.home.title`; delete the
  `owner-visitor-*` snapshots).
- New e2e `web/e2e/open.spec.ts`: a fresh context with no cookies opens `/`, sees "Send files straight to
  another device", picks a file, gets a link, and a second context receives it byte for byte. Assert no
  request to `/api/session` or `/api/login` was made.

Verify: `make test-task T=OPEN-SEND`, `make verify`, `make e2e`, `PROJECT=webkit make e2e`.

## Task 2: OPEN-RELAY-CAP, one address cannot spend the day's relay

- `spec/params.json`: `rate.turnPerDayPerIp: 20`. `spec/params.go`, `spec/params_test.go`,
  `docs/spec/parameters.md`, and the TS params type if it lists keys.
- `docs/spec/server.md` 1 `ratelimit`: `func NewPerDay(n int) *Limiter`. Section 2 table: `POST /api/turn`
  is `rate.turnPerMinPerIp` and `rate.turnPerDayPerIp`. `security.md` T13 control list gains "per-IP daily
  cap".
- Tests, new files: `server/internal/ratelimit/ratelimit_perday_test.go` (burst of n, the next is refused, one
  token back after 24 h / n, using the package's `now` hook) and `server/internal/httpapi/httpapi_turnday_test.go`
  (request 21 from one IP in a day answers 429 `rate_limited`; another IP is still served).
- Code: `ratelimit.NewPerDay` (one line next to `NewPerHour`); in `httpapi` a second limiter checked after
  `a.turnLim` in `turnCreds`.
- Changed in review (2026-12-19): the daily limit is `ratelimit.Daily` (fixed UTC-day window, also per IPv6
  /48, spent after the slot checks and refunded on a failed mint) instead of a `NewPerDay` token bucket, and
  `slot.perNet48Max` (20) caps open slots per /48. server.md 1 and 2 describe the result.
- Check what the client shows for 429 on the turn route (`mapApiError` in `web/src/net/api.ts`) and that
  `copy.md` has a line for it. If it has none, stop and report; do not invent copy.

Verify: `make test-task T=OPEN-RELAY-CAP`, `make verify`.

## Task 3: OPEN-NO-OWNER, remove login, sessions, invites

Spec first:
- `server.md`: intro sentence loses "authenticates the owner"; dependency list loses `golang.org/x/crypto`;
  section 1 `auth` keeps only `SameOriginGuard`, the cookie paragraph goes; `slots.Slot` loses `Guest` and
  `InviteID`, `Create(ip string)`; section 2 loses the login, logout, session and invites rows and the invite
  URL sentence; section 3 SPA fallback is `/r/*` only; section 4 loses `passwd`; section 5 loses `ownerHash`
  and the fixture hash sentence; section 6 loses the auth constructors, `SetOwnerHash`, the invite error rows
  and the `passwd` paragraph.
- `security.md`: assets table loses the passphrase hash row and "Owner session ids" and "invite tokens";
  T15 removed; section 3 item 1 (cookie) removed, the rest renumbered; the "M2 only" Turnstile paragraph
  removed; T11's test column points at the origin-guard tests.
- `spec/params.json`, `spec/params.go`, `spec/params_test.go`, `parameters.md`: remove `auth.*`,
  `rate.loginFailuresPer15MinPerIp`, `rate.loginGlobalPerHourBeforeDelay`, `rate.loginGlobalDelayMs`,
  `rate.inviteRedeemPerHourPerIp`.
- `frontend.md`, `screens.md`, `copy.md`, `components.md`, prototype: remove login, invites, guest, Sign out,
  `login_failed`, `session_expired`, `error.signIn`. `unexpected` body becomes "Nothing was sent past this
  point. Reload the page to start again."
- `testdata/e2e/config.json`, `ops/config/config.example.json`: remove `ownerHash`.

Server:
- `httpapi.go`: remove the login, logout, session and invites routes and handlers, `isOwner`, `owner`,
  `inviteErr`, the redeem limiter, and `Sessions`, `Invites`, `Throttle` from `Deps`. `main.go`: remove their
  construction and the `passwd` subcommand.
- `auth`: keep `SameOriginGuard` and its tests; delete the rest. The guard tests live in `auth_test.go` beside
  passphrase, session and invite tests: delete those functions, keep the guard functions untouched. Delete
  `auth_queue_test.go`, `auth_throttle_attempt_test.go`, `auth_attemptctx_test.go` and remove them from
  `.claude/contract-tests.txt`.
- `config`: remove `OwnerHash`, `SetOwnerHash` and their tests. Add a test in a new file that a config file
  still holding `"ownerHash"` loads (the production file has one).
- `slots`: remove `Guest`, `InviteID`; `Create(ip string)`. The 54 call sites in `slots`, `signal` tests are
  a mechanical `Create(x, false, "")` to `Create(x)`; nothing else in those files changes.
- `web.go`: SPA fallback loses `/login`, `/invites`, `/i/`; `web_owner_routes_test.go` now asserts those
  paths are 404. `metrics.go`: remove `login.*`.
- `go mod tidy` (allowed) drops `golang.org/x/crypto`.

Web:
- Delete `flows/owner.svelte.ts` and its test, `ui/screens/Login.svelte`, `ui/LoginForm.svelte`, their
  gallery entries.
- `router.ts`: remove `login`, `invites`, `guest`. `api.ts`: remove `login`, `logout`, `session`, the invite
  methods, the `invite` option and `hasInvite`. `errors.ts` (flows and ui): remove `login_failed`,
  `session_expired`. `Shell.svelte`, `SendFrame.svelte`, `App.svelte`: remove `owner`, `onsignout`,
  `onsignin`, `signInAgain`.
- `docs/plan/tasks-baseline.json` and `tasks.json`: SCR-OWNER no longer owns `src/flows/owner.svelte.test.ts`.
  SRV-AUTH keeps `beamapp/server/internal/auth`.

E2E:
- `fixtures.ts` `sender` and `helpers.ts` `ownerPage`: `page.goto('/')` in place of the sign-in steps; remove
  `OWNER_PASSPHRASE`. `helpers.ts` near line 155 frees slots by signing out: a sender now frees its slots by
  cancelling or closing the page; keep that helper's contract (slots closed before the next test).
- Delete `login-repeat.spec.ts`. `owner.spec.ts` keeps only its not-found case; rename the file
  `notfound.spec.ts` with its snapshots. `misc`, `sender`, `server-restart`, `visual`, `drag-guard`: remove
  the Sign out and sign-in steps only.
- The header loses a button, so every sender screenshot changes. Regenerate baselines for Chromium, Firefox
  and WebKit, then look at each diff: the only difference allowed is the missing Sign out button.

Verify: `make test-task T=OPEN-NO-OWNER`, `make verify`, `make e2e`, `PROJECT=webkit make e2e`,
`make build`, then `grep -rniE "passphrase|ownerHash|invite|sign ?out|/api/(login|session)" web/src server spec`
returns nothing but intended history notes.

## Task 4: OPEN-DOCS, everything else that still says "owner"

- `docs/product.md` (who it is for, M1 row, M2 "request a file" removed), `docs/architecture.md`,
  `README.md`, `docs/README.md`, `CLAUDE.md` (first paragraph, `make dev` line), `Makefile` help text if it
  names the passphrase.
- `docs/ops/hosting.md`, `runbook.md`, `security-ops.md`, `ops/scripts/install.sh` echo line: remove the
  passphrase steps. Runbook gains "Abuse response": stop the daemon, or set `turn.enabled` to false and
  restart; when to move domains (ADR-0004 trigger).
- `docs/open-questions.md`: a new row recording this change; A5 (abuse contact) marked as now due, owner to
  choose the address.

Verify: `make verify`, `make design-check`.

## Reviews (after task 3, before the hand-off)

Run the project's own reviewers on the whole branch diff: `spec-reviewer`, `security-reviewer`
(httpapi, auth, ratelimit, web, net changed) and `ui-reviewer` (shell, prototype match). Fix what they find,
re-run `make verify`.

## Owner steps (cannot be done by an agent)

1. Read the branch diff, most of all the protected tests (rule 4 above).
2. `git merge open-for-all`, then `git tag -f contract-baseline`, then `make verify` without the unlock
   variable.
3. Deploy with `ops/scripts/install.sh` as the runbook describes. The leftover `ownerHash` in
   `/usr/local/etc/beamapp/config.json` is ignored; remove it when convenient.
4. Smoke: open `https://beam.ashwinsathian.com` in a private window, send a file to a phone.
5. Decide the abuse contact address (A5) and where it appears.
