# ADR-0013: Open sending

Status: accepted, 2026-12-19. Amends ADR-0004 and the M1 and M2 rows of `product.md`.

## Context
Until 1.0.0 only the owner could create a link: `/` showed visitors "This BeamApp belongs to someone else" with a
sign-in link, and guests were planned for M2 through single-use invites. The owner wants anyone who opens the site
to be able to send at once.

The owner gate was the first control for T12 (open-proxy abuse) and, indirectly, for T13 (relay spend): every
slot, and so every TURN credential, came from the owner or an invite.

## Options
1. **Open sending, keep the existing limits (chosen).** No credential on slot creation. Per-IP and global slot
   caps, the create rate limit, the signalling relay budget and the TURN caps stay. Login, sessions, invites and
   the visitor screen go, because nothing is left for them to guard.
2. Open sending behind Turnstile. Stops scripted slot creation, but puts a third-party script and frame on the
   home page (security.md 5 allows none) and a step before the first send.
3. Open sending, TURN for the owner only. Keeps relay spend private, but strangers behind strict NAT cannot
   connect, and the whole login surface stays for one flag.

## Decision
Option 1, plus two new limits:

- `rate.turnPerDayPerIp` (20): TURN credentials handed out per address per UTC day, counted only after the slot
  token and the paired state check out, refunded when no credential is minted. Without it one address could mint
  the whole `turn.dailyMintCap` (200) in minutes, which trips the kill switch and turns the relay off for
  everyone until UTC midnight.
- `slot.perNet48Max` (20): open slots per IPv6 /48. Per-IP keys are /64s, and one home or office often holds a
  whole /48, so without it one network could rotate /64s and take all of `slot.globalMax`. The daily TURN count
  applies to the /48 too.

A sender that leaves the page cancels and says `bye`. The server closes a slot nobody has claimed on the
sender's `bye` alone (before 1.0.1 it waited for both sides), so it usually stops counting against the
address's `slot.perIpMax` at once. The browser may unload before the message leaves; the slot then expires on its TTL.

Removed: `/api/login`, `/api/logout`, `/api/session`, `/api/invites*`, the `/login`, `/invites` and `/i/*` pages,
the `__Host-s` cookie, `beamapp passwd`, `config.ownerHash`, `auth.*` and the login and invite rate parameters,
and the `golang.org/x/crypto` dependency. `SameOriginGuard` stays: sibling subdomains are same-site and could
otherwise make a visitor's browser create slots.

## Consequences
- The product's anti-goal "an open proxy for strangers" still holds for data: the server relays at most
  `signalling.maxBytesPerSlot` of sealed signalling per slot. TURN is weaker: credentials are minted only for the
  peers of a paired slot, but whoever holds one can relay to any peer until it is revoked on slot close or
  expires (`turn.credentialTtlSec`). The mint caps bound how many exist. It no longer holds for who may start a
  transfer.
- An attacker with many IPv4 addresses or many /48s (a botnet, a proxy pool) can still fill `slot.globalMax` and
  spend `turn.dailyMintCap`. Both fail closed (no new links, no relay) and recover by themselves; the response is
  in security.md 6. Turnstile (option 2) is the next step if this happens.
- Relay cost has no hard ceiling. The mint caps bound how many credentials exist, not how many bytes flow through
  them; a credential lives up to 6 h. The billing alert (`turn.billingAlertGbPerMonth`) and `turn.enabled: false`
  are the spend controls.
- Everyone behind one NAT shares the per-IP limits.
- Abuse on `beam.` can reach the sibling apps' reputation (ADR-0004). The migration trigger is now any abuse
  report, not only one involving a guest.
- An abuse contact is due now rather than at M2: hello@ashwinsathian.com (owner, 2026-12-19).
