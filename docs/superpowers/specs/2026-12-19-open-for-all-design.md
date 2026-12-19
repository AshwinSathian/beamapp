# Open for all: design

Status: approach chosen by the owner on 2026-12-19 (option 1). Written by Claude; the calls marked "my call"
were not discussed and are open to correction.

## Intent

Anyone who opens `beam.ashwinsathian.com` lands on the send screen and can share at once. No "This BeamApp
belongs to someone else", no sign-in, no invites. Receiving by link is unchanged.

## What exists today

- `POST /api/slots` answers 401 unless the request carries the owner cookie or `Authorization: Invite <token>`
  (`server/internal/httpapi/httpapi.go`, `createSlot`).
- `App.svelte` shows the send flow only when `owner.session === 'owner'`; everyone else at `/` gets
  `Visitor.svelte`.
- Claiming a link, signalling and TURN are already open to anyone holding a slot token.
- The gate is pinned by protected files: `server.md` 2, `security.md` T12, T15 and section 6, `screens.md` 4,
  `copy.md` 6, the prototype, `httpapi_test.go`, `owner.spec.ts`, and the `sender` fixture in
  `web/e2e/fixtures.ts`, which signs in before every sender test.

## Approaches

1. **Open sending, keep the existing limits (chosen).** Slot creation needs no credential. The per-IP and
   global slot caps, the create rate limit, the signalling relay budget and the TURN caps stay. Login,
   sessions, invites and the visitor screen are deleted because nothing is left for them to guard.
2. Open sending behind Turnstile. Stops scripted slot creation, but adds a third-party script and frame to the
   home page, which `security.md` 5 rules out today, and a step before the first send.
3. Open sending, TURN for the owner only. Keeps relay spend private, but strangers behind strict NAT fail to
   connect, and it keeps the whole login surface alive for one flag.

## Goals

- `/` is the send journey for every visitor, with no network call before the user picks something.
- No owner concept in the product: no login, session cookie, invites, passphrase, `passwd` command.
- The controls that the owner gate used to provide for T12 and T13 are replaced by named, tested limits.
- Specs, copy, prototype and contract tests say what the code does.

## Non-goals

- Accounts, history, a send-to-me inbox. The "request a file" invite (M2) goes away; a stranger can now send
  to the owner by opening the site.
- Search traffic. `noindex` stays (my call): the site is open to use, and staying out of search results keeps
  it away from drive-by abuse and Safe Browsing attention on the shared domain.
- A runtime switch that closes sending again. Stopping the daemon and `turn.enabled: false` are the levers
  (runbook). Add a switch if the first abuse report shows they are too blunt.

## Anti-goals

- A change that leaves the login endpoint or the passphrase hash in place as dead surface.
- Weakening any existing test to get green. Tests that pinned the gate are replaced by tests that pin the open
  behaviour; nothing else about them changes.

## Design

**Server.** `createSlot` ignores `Authorization` and creates a slot for any same-origin request, subject to
drain, `rate.createPerMinPerIp`, `slot.perIpMax` and `slot.globalMax`. Routes `/api/login`, `/api/logout`,
`/api/session`, `/api/invites*` and the SPA fallback for `/i/*` and `/login` are removed and answer 404 like
any unknown route. Package `auth` shrinks to `SameOriginGuard`, which still protects slot creation and `/ws`
from sibling subdomains. `slots.Slot` loses `Guest` and `InviteID`; `Store.Create` takes only the IP. Config
drops `ownerHash` and `SetOwnerHash`; `beamapp passwd` is removed. `Load` already ignores unknown JSON fields,
so the production config file with a leftover `ownerHash` still loads. `golang.org/x/crypto` leaves `go.mod`.
`spec/params.json` loses `auth.*`, `rate.loginFailuresPer15MinPerIp`, `rate.loginGlobalPerHourBeforeDelay`,
`rate.loginGlobalDelayMs` and `rate.inviteRedeemPerHourPerIp`.

**Relay fairness (new).** Today one visitor can spend the whole `turn.dailyMintCap` (200) in a few minutes:
five slots per IP, four mints per slot, ten creates a minute. That turns the relay off for everyone until UTC
midnight. A new limit `rate.turnPerDayPerIp` (20, my call: ten relayed transfers a day from one address)
sits next to `rate.turnPerMinPerIp` on `POST /api/turn` and answers 429 `rate_limited`. It is a
`ratelimit.Limiter`, so no new mechanism.

**Web.** `App.svelte` renders `SendFrame` at `/` for everyone and makes no session check. Removed:
`OwnerFlow`, `Login`, `LoginForm`, `Visitor`, the `login`, `invites` and `guest` routes, the API methods for
them, the `login_failed` and `session_expired` error codes, and the Sign out button in the header.

**Copy.** `visitor.*`, `login.*`, `invites.*`, `shell.signOut`, `shell.invites`, `login_failed` and
`session_expired` are removed from `copy.md`. The `unexpected` body ends "tell the owner of this BeamApp",
which means nothing to a stranger; it becomes "Nothing was sent past this point. Reload the page to start
again." (my call, by deletion). The send home copy already speaks to anyone and stays.

**Docs.** A new ADR-0013 "Open sending" records the decision and amends ADR-0004 (the migration trigger now
reads "any abuse report", not "involving a guest"). `product.md`, `architecture.md`, `server.md`,
`security.md` (T12 control list, T15 removed, section 3 item 1 removed, section 6 rewritten), `frontend.md`,
`screens.md`, the prototype, `CLAUDE.md`, the README and the ops docs follow.

## Risks the owner accepts with this change

- **Relay cost has no hard ceiling.** The mint caps bound how many credentials exist, not how many gigabytes
  flow through them. A credential lives up to 6 h and a relayed transfer can be large. The billing alert
  (`turn.billingAlertGbPerMonth`) and `turn.enabled: false` are the only spend controls. The server never sees
  relay bytes, so it cannot meter them.
- **Shared addresses share limits.** Everyone behind one NAT (an office, a mobile carrier) shares five open
  slots and the per-IP rates.
- **Domain reputation.** Abuse on `beam.` can reach the sibling apps (ADR-0004). The migration to a dedicated
  domain stays a config change.
- **No abuse contact is published.** Open question A5 was deferred to guest invites. It now applies. The
  address is the owner's to choose; nothing in this change invents one.

## Constraint on how this lands

Most of the diff is in protected files. The edit hook blocks them unless the session runs with
`BEAMAPP_ALLOW_SPEC_EDIT=1`, and only the owner moves the `contract-baseline` tag. The plan
(`docs/plan/2026-12-19-open-for-all-plan.md`) assumes an unlocked session and ends with the retag.
