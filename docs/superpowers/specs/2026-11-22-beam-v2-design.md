# Beam v2 design: anonymous device discovery with one-time pairing

Status: design, revision 4, for owner approval. Supersedes the owner-hosted, link-per-transfer product in
`docs/product.md`. Nothing here is implemented.

Date: 2026-11-22. Author: Claude (Opus 5), with the owner in conversation. Nine adversarial reviews over three
rounds (applied cryptography ×3, Cloudflare platform ×3, product/UX + accessibility ×3), plus a builder-check.
§14 records what each round overturned — including every place a later revision had to undo an earlier one.

---

## 0. Read this first: the re-baseline is one owner-driven commit

v2 cannot be built incrementally on v1's contract gate. `beam/v1` is baked into
`web/src/engine/{kdf,handshake,aead}.ts` and `testdata/vectors/`, and `scripts/gate.py` fails on any done-task
regression. **Starting any v2 task against the current baseline fails `make verify` by construction.**

So before task one, a single commit — milestone **MC** in §12 — moves the whole repo. It touches these
protected paths, and the owner approves the list as a whole:

| Path | What changes |
|---|---|
| `docs/spec/crypto.md` | three schedules, renamed labels, `beam/v2` |
| `docs/spec/protocol.md` | rooms, doorbells, codes, the three pairing rounds; slots deleted |
| `docs/spec/engine.md` | changed `transcriptHash` / `deriveKeySchedule` / `sealSig` signatures |
| `docs/spec/frontend.md` | routes, `SignallingClient`, explicit constants |
| `docs/spec/server.md` | **deleted**, replaced by `docs/spec/worker.md` |
| `docs/spec/security.md`, `parameters.md`, `docs/testing.md` | rewritten for the Worker and the new layers |
| `spec/params.json` + `spec/params_test.go` | `slot`/`auth`/`turn`/`server` deleted; `room`/`code`/`pair`/`budget` added. The protected test asserts deleted keys |
| `testdata/vectors/*` (6 files), `tools/vectors/main.go` | regenerated; `make vectors` is owner-run |
| `web/src/flows/errors.test.ts` + `errors.ts` | `ERROR_CODES` is an exact ordered array of 25; 7 go, ~10 arrive |
| `.claude/contract-tests.txt` | 11 Go entries removed; `gate.py` fails on a *missing* listed file |
| `docs/plan/tasks-baseline.json` | **regenerated**, not merged, or the gate fails forever on 13 Go pairs |
| `Makefile`, `web/playwright.config.ts`, `web/e2e/fixtures.ts`, `web/.size-limit.json`, `.github/workflows/ci.yml`, `web/tsconfig.json`, `web/eslint.config.js` | repointed off the Go server |
| `docs/design/copy.md` | the new strings in §9; binding verbatim per CLAUDE.md rule 7. Plus a **date format** row, which the formats table lacks and three features need |
| `docs/design/screens.md` | **~22 new rows** — see below. Without them no UI task is writable |
| `CLAUDE.md` | repo map, `make dev`, rule 5 |
| ADRs | 0002, 0004, 0006, 0007, 0011 superseded; 5 new. 0001, 0003, 0005, 0009, 0010 survive |

Then the owner runs `git tag -f contract-baseline` in that commit. **The tag keeps its name** — it is embedded
in protected `scripts/gate.py` and in CI.

Measured, not guessed: **57 plan tasks (50 done)**, **791 test cases across 142 files**. v2 changes or deletes
**~420 cases, ~250 outright**. `server/` is 3.3 kLOC plus 3.7 kLOC of tests, 130 test functions, 10 completed
tasks. What survives is ~370 cases — the engine's framing, manifest, names and transfer logic, all of
`sinks/`, all of `sw/`, the property suite, the UI leaf components.

**The screens table is the single biggest planning deliverable in MC.** `screens.md`'s locked row format —
screen, route, flow state, BeamLine `from`/`to`/`track`/`stage`, stage copy, object column — is what every v1
UI task was built against, and `components.md` makes the BeamLine mandatory on any screen involving a
transfer. §8 here is prose, which is not buildable. The rows, minimum: home (0 devices / ≥1 / mid-transfer),
network (window closed / open / empty / empty-but-paired-elsewhere / over cap), show-a-code, code entry
(+ expired, + already claimed), scan (pre-permission / scanning / denied / stray QR), picker ×5, mismatch,
paired, incoming pair request, incoming transfer, auto-accept offer, duplicate-device prompt, Settings, both
capacity states, no-direct-path. Until they exist, §12's "~14–18 UI tasks" is unestimatable as well as
unbuildable.

**Owner approvals needed before MC:** this document, and the dev dependencies `wrangler`,
`@cloudflare/workers-types`, `@cloudflare/vitest-pool-workers` (§13.1 — it is not optional, for the reason
given there). `npm install` is denied in settings. **No runtime dependency is needed**: `jsqr@1.4.0` and
`uqr@0.1.3` are already in `web/package.json`, `uqr` is already lazy-imported by `QRCode.svelte`, and `jsqr`
is present and unused — pre-approved for exactly this. `BarcodeDetector` must **not** be used; it is
Chromium-only, and jsQR decodes everywhere including iOS Safari.

---

## 1. Intent

Beam v1 was one person's tool: the owner's Mac served the app, the owner logged in, made a slot, sent a link.
Every transfer began with a URL a human carried out of band.

Beam v2 is a public tool and the link goes away. You open the page and the devices you have paired with are
already listed, wherever they are. A device on your network can be met by opening a ten-minute window. First
contact is a one-time ceremony — a code to find each other, then a check a camera does for you — and
afterwards the pair is remembered in both browsers and sending takes three taps.

Why: the browser-only, nothing-stored, end-to-end-encrypted transfer core already exists and passes a large
contract suite. What it lacks is a way in that does not require ferrying a URL.

## 2. Goals, non-goals, anti-goals

| Goal | Measure |
|---|---|
| **Three taps to send to your own device** | Pick files, pick the device, done. **Zero interaction on the receiving device** for a pair granted auto-accept — which is **desktop Chromium only**, for the platform reasons in §8 |
| No account, no install, no link | **One check, once per pair, ever — a scan, or five taps.** The network path needs no code at all, and on the scan path the check is done by a camera, not a human |
| **The ceremony fails closed** | No single tap, and no absent human action, can ever pair a device. A wrong check never pairs |
| Anonymous until paired | An unpaired peer learns an ephemeral public key, a handle and a coarse device class. A party who completes round 2 and cancels also learns the static public key — a device fingerprint, not a capability (§6). `dk_self`, the only reachability secret, is behind the check |
| Consent before bytes | No unpaired peer can push bytes. No peer at all, unless you granted auto-accept from Settings |
| Not discoverable by default | A fresh tab is listed to nobody. Being listed is a ten-minute window you open; **reading the list is not gated** |
| Durable pairing, honestly | A paired peer needs no human step again. Storage loss means re-pairing each device — one check each. On iOS the trigger is **a week with no visit to Beam**, so an active user never loses a pairing and an occasional user loses them together |
| Reach anywhere | A paired peer is reachable while its tab is open, on any network, at **two sockets per device regardless of pair count** |
| Zero recurring cost | Inside Workers free-plan limits — with the honest caveat in §3.5 that a determined attacker can exhaust a shared daily quota and that this is not fixable on the free plan |
| Lossless, unchanged | v1's lossless contract holds byte for byte |

**Non-goals.** Accounts, server-side contact lists, stored or offline delivery, native apps, background
transfer, broadcast to many peers, server relay of file bytes, a server that can enumerate pairings,
**live presence for paired devices** (§5 explains why it is out of scope rather than merely unbuilt),
**migrating a pair list between browsers** (§14), i18n — **English-only, stated**.

**Anti-goals.** A stranger sends you a file without consent. Discovery becomes a social surface. A pairing
that looks confirmed but authenticates nothing. Silent relay that costs the owner money. A fingerprintable
identity: anything stable and server-visible that correlates a device across networks and days.

## 3. Constraints

### Platform

1. **A browser cannot see a LAN.** No mDNS, no broadcast, no port scan. "On this network" can only mean *the
   server grouped our sockets by public IP*. CGNAT and office NATs put strangers together; dual-WAN or an
   IPv4/IPv6 split separates two devices on one Wi-Fi. **The network is a convenience and never a trust
   signal** — which is why §8 puts it on its own screen, behind the paired list.
2. **IPv6 normalises to /64 before hashing.** SLAAC privacy addresses give each device its own rotating /128
   off a shared /64, so hashing the full address puts every device in a household in its own room and moves a
   device when its address rotates. v1's Go server already did this.
3. **Zero recurring cost means no TURN.** Direct ICE only, STUN from `stun.cloudflare.com`. Two symmetric NATs
   cannot form a path; that transfer fails with a named error. A bring-your-own-TURN field exists for anyone
   with a relay.
4. **Two free-plan counters bind, and one of them is undetermined by ~500×.** Verified against Cloudflare docs
   2026-11-22.
   - **DO duration: 13,000 GB-s/day.** Hibernation is all-or-nothing: any `setTimeout`, `setInterval`,
     outbound `fetch`, DO-to-DO RPC, outbound WebSocket, unfinished `waitUntil` or standard-WS use pins an
     object, and it bills wall clock until eviction at 70–140 s. One pinned object is ~11,059 GB-s/day — 85%
     of the budget; two is an outage. **The docs contradict themselves** on whether an ordinary wake bills
     only the handler's wall clock (FAQ) or bills until hibernation ten seconds later (pricing Example 3). At
     200 daily users that is 0.06% versus 35% of the budget, and breaking points of ~7,000 versus **~570
     daily users** — which sits on top of the target. Spike 1 (§12) measures GB-s *per wake*, not just totals.
   - **DO requests: 100,000/day, separate from the Worker's 100,000**, counting every incoming WebSocket
     message. A documented 20:1 ratio applies to "compute requests billing-only"; whether it applies to free
     quota enforcement decides 2.9% versus 31% of the ceiling. The spike settles it.
   - Rows written (100,000/day) are **not** a constraint here, because §5 writes zero rows. Worker requests
     (~2%) and static assets (free, unlimited) are not binding — provided the Worker stays off the asset path
     (§3.7).
   - **Therefore the single design constant that governs cost: no Durable Object may receive JS-waking events
     at a sustained rate above one per 10 seconds. Bursts that complete inside one window are free.** The
     sustained rate is what stops an object ever reaching its idle window and pins it; contiguous events — a
     knock and its socket close, a join and its roster push — merge into one billed window and are fine. Every
     decision in §5 is checked against that, not against object count.
   - **The keepalive interval is the highest-leverage number in the design, not a tuning detail.** At 200
     daily users, keepalives are **81% of all incoming messages**. Moving from 45 s to 120 s takes the
     pessimistic request load from 32% of the ceiling to 16%, roughly doubling headroom from one constant, at
     zero duration cost because auto-responses never wake the object. Spike 1 measures Cloudflare's
     undocumented idle-disconnect threshold and the interval is set as high as that allows.
5. **On the free plan, one anonymous tab can exhaust a shared daily quota and stop the service for everyone
   until 00:00 UTC.** Load the page (so the same-origin guard passes), open one socket, send 1-byte messages:
   100,000 DO requests in 50 seconds. Or send one real message every 9 seconds on ten sockets so no object
   ever reaches its idle window: ten pinned objects exhaust the duration budget in ~2.5 hours. §10 adds
   per-connection rate limiting inside the object, which raises the cost of the attack but cannot remove it,
   because the quota is per-account and the Worker cannot tell a real client from a hostile one. **This is
   §15 question 5 for the owner**, not something to bury: accept the risk, or treat the $5/month Workers Paid
   floor as the mitigation.
6. **Keepalive pings are not free.** The request-free thing is an RFC 6455 protocol ping, which browser
   JavaScript cannot send. An app-level ping answered by `setWebSocketAutoResponse` is free of *duration* but
   is still an incoming message against the DO request counter. The 45 s interval is bounded above only by
   Cloudflare's **undocumented** idle-disconnect threshold, which Spike 1 must also measure.
7. **A Worker cannot set a header on a static asset it never sees.** Owning the CSP in Worker code forces the
   Worker onto the asset path, which is exactly what turns the at-capacity screen into a bare 429 on the free
   tier. The CSP therefore lives in `_headers`, generated at build time from one TypeScript constant so it
   still has a single owner and a test. §3.4's "assets are free" and the capacity story in §10 both depend on
   this.
8. **Cloudflare closes idle sockets after an unpublished interval and terminates all sockets on code
   releases.** Reconnect with jittered exponential backoff, or a global Cloudflare release becomes a
   self-inflicted thundering herd against a daily counter.
9. **A Durable Object never changes location**, and placement follows the first `get()`. Harmless for a
   network room, whose members share a NAT and so share a geography; and harmless for a doorbell, which the
   device itself opens and whose name changes daily.
10. **The client's clock cannot be trusted for anything the protocol derives a name from.** A device two
    hours fast would listen on a doorbell name no peer computes and ring names nobody is listening on — total,
    silent, unattributable failure that never appears in development because dev machines run NTP. The Worker
    therefore stamps `{epoch, serverTimeMs}` on every `/ws` accept and every derivation uses it.
11. **Local IP behaviour is version-dependent.** Miniflare has injected and then stripped `CF-Connecting-IP`
    across releases. The room-id derivation therefore needs an **injectable IP source**; that is a design
    requirement, not a test detail, and Spike 1 asserts the current behaviour.
12. **IndexedDB is evictable, and on iOS it is evicted on a timer.** WebKit removes script-writable storage
    for a site with no *user interaction* in seven days of browser use, and having the page open is not
    interaction. A receive-only laptop loses its pairings with the user doing nothing.
    `navigator.storage.persist()` helps where granted and is not a guarantee. The builder re-verifies current
    WebKit behaviour at build time.
13. **Silent writes need a persisted directory handle, which most platforms do not have.** Safari desktop and
    iOS have no directory picker; Chrome Android has none; and even on Chromium a stored handle needs
    `requestPermission()` on a user gesture after a browser restart. So auto-accept is desktop-Chromium-only,
    and `OPFS_SINK_ENABLED` is still `false` pending `OPFS-SAFARI`.
14. **A typed code has ~30 bits** (6 characters, 32-symbol alphabet) and cannot be a key.
15. **`RTCDataChannel` cannot move into a worker in Chrome.** Unchanged from v1.

### Self-imposed

16. **No new cryptographic primitives.** P-256 ECDH, HMAC-SHA-256, AES-256-GCM, HKDF from HMAC. No PAKE — see
    §4 for the arithmetic, which is now the reason rather than the process.
17. **No `setTimeout`, `setInterval`, outbound `fetch`, DO namespace binding, DO RPC or `ctx.waitUntil`
    anywhere in the Worker's Durable Object tree.** Enforced by `no-restricted-syntax` **and**
    `no-restricted-properties` with explicit selectors, plus a ban on importing DO bindings inside that tree.
    A `no-restricted-globals` rule — which revision 2 specified — catches `setTimeout` but passes
    `ctx.waitUntil`, `env.ROOM.get(id)`, `stub.method()` and `new WebSocket(url)`, which is every case that
    matters.
18. The engine stays pure. Design tokens only. Spec-first.

## 4. Approaches considered

### Discovery and signalling

**A. One Worker, two Durable Object classes. (chosen)** The Worker serves static assets and upgrades `/ws`.
`RoomDO` is one object per hashed, /64-normalised IP. `RendezvousDO` is one class with two name spaces:
`dev:` (a device's doorbell) and `code:` (a one-time pairing code). Both hold state in memory plus hibernation
attachments, write **no storage rows**, and run no timers. Both are declared under `new_sqlite_classes`,
because the free plan offers only the SQLite backend.

Rejected: **B** a Go server on a VPS (the owner set zero recurring cost; one region); **C** the owner's Mac
(strangers' signalling through a home uplink, the owner's IP in every ICE exchange); **D** a third-party
broker (it learns who talks to whom).

### First-contact authentication

**A. Machine comparison by camera, with full transcription as the fallback. No confirm button in the product.
(chosen)**

The typed code is a *rendezvous address*, not a key. Both devices run ephemeral ECDH and verify a mandatory
key-confirmation tag. Then:

- **Primary — scan.** The initiator shows a QR of the transcript hash; the answerer points its camera at it
  and the devices compare. No human judgement, ~5 s. `design-system.md` §6 already reserves the `qr` icon for
  this action, and `.c-qr` already exists in the prototype.
- **Fallback — tap the symbols** (no camera, permission denied, or two humans on a phone call). The answerer
  enters all five SAS symbols, one position at a time, by tapping the one it was told from **eight**
  candidates. 8⁵ = 15 bits of human channel, five consecutive acts of bad faith to bypass, one wrong tap and
  the whole thing fails closed.

Both paths **fail closed**: a wrong or absent human action never pairs.

**B. Compare-and-confirm — both sides press "They match".** Revision 1's design. Rejected, and the reason
matters more than the numbers: the guess *is* the win, so Kainda, Flechais & Roscoe's measured 0–13.3%
security-failure rate (SOUPS 2009) is the attacker's per-attempt success probability, and the cheapest tap on
the screen is the insecure one. `docs/design/review.md` B3 already closed this exact pattern as a Blocker in
v1.

**C. Compare-and-select from N rows.** Revision 2's design. Rejected — and my own argument against it was
wrong, which is worth recording. I claimed select-3 traded a 40-bit channel for a 1.58-bit one and was
therefore worse than confirm; that compared the attacker's win *given* a guess (1/3) against the *rate* of
guessing (13%). The right figure is `g × 1/N`, which makes select-3 roughly 3× **better** than confirm. It is
rejected for a different reason: every compare-and-pick form shares confirm's failure mode, because a human
who does not read can still land on "paired". Beating confirm on `N` is optimising the wrong thing. For the
record, under the pessimistic `g = 1`, N would have to be ≥ 8 — and eight rows of five tiles with names is
~800 px, so the honest user must scroll to compare, and a screen reader hears 40 names (25–40 s) before it may
act.

**D. Treat the typed code as a key (v1's `K_link` shape).** Rejected: 30 bits, grindable by anyone who reaches
the rendezvous.

**E. CPace, a real PAKE.** Rejected for this version on arithmetic: CPace over a 6-character code gives
2^-30 per online attempt with no human step; the scan path is machine-exact and the picker path is 15 bits of
*deliberate* human action with one attempt per code. A PAKE's value here would be removing the human from the
fallback path. Future work; §6 binds the offered-mode set so it cannot be stripped by a downgrade.

**F. No pairing at all (Snapdrop's model).** Rejected: authenticates nothing.

### Cross-network reach

**A. A per-device doorbell named by a rotating hash of a per-pair secret. (chosen)** §5. Note honestly what
this does and does not buy: it is a **reachability** fix, not a billing fix. The billing saving came from
deleting always-on room presence in favour of the ten-minute window, and that change would have paid the same
dividend on a shared-room shape. Many-small objects multiply the per-object 128 MB floor and are cheaper only
because they stay under the one-wake-per-10-seconds cliff.

**B. A live socket to one object per pair.** Revision 1's design. Rejected: a device with 20 pairings opens 21
sockets, so every metered counter is linear in the number the product is designed to grow; and one socket
announcing a device's whole pair set, seen alongside its IP, links home, office and cellular addresses into one
trajectory and reveals the graph's shape.

**C. Naming the doorbell from the device's static key.** Revision 2's design. Rejected: it makes reachability a
permanent, unrevocable capability held by every peer the device ever met (§6).

## 5. Architecture

```
┌───────────────── browser ─────────────────┐     ┌──────── Cloudflare edge ────────┐
│ UI (Svelte 5)                             │     │ Worker: _headers assets, /ws     │
│  ├ home: your devices                     │◄───►│   ├ RoomDO       dev:  doorbell  │
│  ├ network screen (10-min window)         │ WSS │   └ RendezvousDO code: one-time  │
│  ├ pairing: scan, or tap the symbols      │     └──────────────────────────────────┘
│  └ transfer screens (v1, unchanged)       │
│ identity + pair store (IndexedDB)         │
│ net: signalling + RTCPeerConnection       │
│ crypto worker: engine                     │◄════ WebRTC data channel, E2E AES-GCM ═══►  peer
│ sinks + service worker (v1, unchanged)    │
└───────────────────────────────────────────┘
```

### Two sockets per device, and why that number holds

1. **The doorbell.** `RendezvousDO` named `dev:<devId_t>`, where
   `devId_t = HMAC(dk_self, utf8("beam/v2/dev") || u64be(epoch))` truncated to 16 bytes. `dk_self` is a
   **32-byte doorbell secret, one per device**, generated at first pairing and sealed to each peer in round 3.
   A device holds one socket here while its tab is open.

   One secret per device rather than one per pair, deliberately: a per-pair secret would mean a per-pair
   doorbell name, so a device with 12 pairings would have to *listen* on 12 names — the fan-out this design
   exists to remove, merely moved to the receiving side.

   **Rotation is decoupled from Forget.** `dk_self` rotates on a fixed long cadence (proposed every 30
   epochs), piggybacked on ordinary sessions, so delivery is amortised and never urgent. **Forget takes
   effect locally and immediately** — the pair is dropped, so a forgotten peer's knock fails the HMAC lookup
   in §6 — and additionally marks that peer for exclusion from the next scheduled rotation, which completes
   the revocation of its reach.

   Tying rotation to Forget, as an earlier revision did, breaks the product: a 20-pair device would have to
   deliver a fresh secret to 19 peers, each delivery needing both devices online simultaneously inside one
   grace epoch. A phone awake at night and a work laptop awake by day are never both online, so one Forget
   would permanently orphan a pairing unrelated to it, with no error and no notice to either side — and it is
   an attacker-controllable 19× request amplification from one tap. The residual of decoupling is stated in
   the §5 table: until the next rotation, a forgotten peer can still compute the doorbell name, see that the
   device is online, and wake its object. That is far cheaper than orphaning N−1 pairings.
2. **The network room**, only while a discovery window is open: `RoomDO` named
   `HMAC(SECRET, u64be(epoch) || ip64)` truncated to 16 bytes.

**A third name space, `pair:<rvId>`, carries signalling** — declared here because an earlier revision used it
implicitly and budgeted nothing for it. A doorbell socket closes after one knock, so SDP and ICE cannot happen
there; the knock carries `rvId` and both peers meet at `pair:<rvId>` on the same `RendezvousDO` class. Its
~400 upgrades and ~4,800 messages per day at the §3.4 model are inside that section's budget. So the class has
three name spaces — `dev:`, `code:`, `pair:` — and the socket inventory is two long-lived per device plus one
transient per transfer.

A transfer adds one transient socket while signalling. **Nothing polls.** Live presence for paired devices is
an explicit non-goal, because observing a doorbell means connecting to it: rendering a 12-pair list with live
presence would open 13 sockets, restoring exactly the fan-out the doorbell removes and handing the server a
live read of the pair graph by watching which names one IP connects to. Instead the list shows **locally
stored** last-seen, and liveness is discovered at send time: "Ringing…" → connect → online or timeout.

### Rules both classes obey

- **Zero storage rows, ever.** Presence rebuilds in the constructor from
  `getWebSockets().map(ws => ws.deserializeAttachment())`; each socket carries only its own entry (~300 bytes
  against a 16,384-byte cap, so a whole-roster attachment is forbidden). This removes the rows-written abuse
  surface entirely.
- **No timers, no outbound I/O, no DO-to-DO calls** (§3.17). The architecture genuinely avoids needing one: a
  peer rings a device by connecting *its own* socket to that device's doorbell, which relays inside one object.
- **Keepalive 45 s**, answered by `setWebSocketAutoResponse`.
- **Per-connection rate limiting inside the object** — a token bucket, closing `1008` past N messages per
  10 s, plus a per-connection message total and lifetime cap. The object is the only place that can see one
  socket's rate; a per-object socket cap is ruled out because it would be a lock-out primitive, the object
  being unable to tell the owner from a squatter.
- **A doorbell socket sends exactly one fixed-size knock frame and is then closed.** That is an ICE and
  streaming control, **not** a quota control: it bounds messages per socket while leaving *wakes per object*
  unbounded, and an attacker opening a fresh socket per knock every 9 seconds pins the object — worse than a
  persistent socket would be, since a bucket can drop messages 2..N without a wake whereas an upgrade always
  wakes. Admission is itself the wake, so no in-object mechanism can fix it. The control is therefore
  **outside** the Worker: the doorbell name goes in the URL path (`/ws/dev/<devId_t>`) and the one free
  Cloudflare Rate Limiting rule is keyed on **that path segment**, bounding knocks per doorbell rather than
  per IP — the one key an attacker cannot rotate.
- **Why an honest listener survives the one-knock rule:** keepalives are auto-responses and never reach
  `webSocketMessage`, so a device's own long-lived socket sends no frames at all. Without that stated, a
  builder ships a listener that closes itself after 45 seconds.
- **Liveness is pushed, not polled.** Every roster push includes each member's `lastSeen` from
  `getWebSocketAutoResponseTimestamp`, and the roster is pushed on every real event; clients age peers locally
  against their own clock. Revision 2's "clients treat presence older than two keepalives as stale" was not
  implementable, because a client never sees those timestamps and a doorbell holding one quiet socket has no
  next real event, ever. A ring *is* a real event, so the ring handler checks the timestamp and answers
  `offline` rather than hanging.
- **Nothing is addressed before it is cheap to refuse.** A same-origin guard on `/ws` (`Origin` plus
  `Sec-Fetch-Site: same-origin`, ported from `server.md`; without it any page on the internet could open a
  socket into a room) and the 16 KiB read limit. Note what Cloudflare Rate Limiting can and cannot do here:
  rules run before the Worker, in the `http_ratelimit` phase, but they count **HTTP requests**, and a
  WebSocket is one request — so they bound socket *churn*, never message volume. The free tier gets **one**
  rule, IP characteristic, 10-second period, Block for 10 seconds, which an attacker reconnecting every 11
  seconds walks straight past. That single rule is spent on the doorbell path above, and the in-object token
  bucket is the only defence against message volume.
- **One static Workers secret, never rotated**, with the epoch inside the HMAC input. Revision 2's
  rotating-secret object was an undeclared third class that had to write rows, put a Durable Object on the hot
  path of every upgrade, and in its `scheduled()` form could not work at all. The per-epoch value rotates
  daily with zero moving parts, zero rows, no cron, and the overlap becomes a client rule: accept epoch `e`
  and `e−1`.
- Ported from `server.md`, or they vanish with the tag: resume tokens and the socket-replacement rule, the
  12,288-byte `d`-payload cap, the per-connection send queue, the close-code contract (`4008`, `1008`, `1009`,
  `1012`). The v2 spec carries a "ported from server.md" table, one row per rule, each pointing at the v2 test
  that pins it.

### What the server sees and never sees

| Sees | Never sees |
|---|---|
| Every connection's public IP, on room and doorbell sockets alike | File bytes, names, sizes, counts |
| Ephemeral public keys, handles, device class, key-confirmation tags, the offered-mode bitfield | Static identity private keys; pair secrets; doorbell secrets; SAS values |
| A device's own rotating doorbell name | Static **public** keys — unless it mounts the active attack the check exists to expose, and the commitment in §6 means it cannot get them even then without the check failing |
| Short codes while they live (≤10 min), and it can **claim** one before the legitimate peer — that is the active attack the check catches | Plaintext SDP, ICE candidates, pairing payloads |
| That two sockets met at one rendezvous, and the length and timing signature of a pairing versus a session | Any device's set of pairings. Nothing polls, so there is no per-pair connection pattern to observe |

Honest residual: a device online across an epoch boundary attaches to two names from one IP, which links those
two names. And `(IP, rendezvous, time)` on every transfer reconstructs part of the graph over weeks. Both are
accepted and stated rather than claimed away.

### Client modules

New: `web/src/identity/`, `web/src/discovery/`, `web/src/pairing/`, `worker/`.
Changed: `net/signalling.ts`, `net/peer.ts` (TURN out, BYO-TURN in), and `web/src/flows/` — **a rewrite of both
state machines**, not a prepended stage: the sender's phases are `pick → creating → sharing → handshaking` and
the receiver's `landing → claiming → handshaking`, all slot- and link-shaped, with ~80 transition tests.
Deleted: `server/`, `ops/`, owner auth, slots, invites, `LoginForm.svelte`, the owner flow.
Unchanged: `sinks/`, `sw/`, `engine/{bytes,frames,manifest,names,messages,transfer,pipe,io}.ts`,
`tests/property/`, the UI leaf components, the design system.
**Changed inside the engine**, which revision 1 wrongly called unchanged: `kdf.ts` (`beam/v1/` literals),
`handshake.ts` (`transcriptHash` hard-codes the prefix and takes a 16-byte `slotId` and exactly two public
keys; v2 needs four), `aead.ts` (the three AAD strings; `sealSig`/`openSig` bind `slotId`), and the crypto
worker's `init` RPC.

## 6. Cryptography

### Roles

v1's label table is exhaustive and role-shaped, with **no `data/r2s`**, because the v1 receiver never sends
file data. v2 lets either device send. If an implementer reads `s` as "whoever is sending this transfer", two
devices that both initiate derive the same keys and the same nonce sequence from one PRK — **AES-GCM nonce
reuse: plaintext recovery on every sealed message, then recovery of the GHASH subkey and arbitrary forgery of
control frames.** The DEV-only nonce check in `aead.ts` is per-process and tree-shaken in production.

Normatively: **`L` is the side whose 65-byte uncompressed `pk_i` sorts bytewise lower, `H` the other**, fixed
for the whole session independently of who sends files. The labels are **renamed** to
`sig/l2h`, `sig/h2l`, `ctrl/l2h`, `ctrl/h2l`, `data/l2h`, `data/h2l`, `conf/l`, `conf/h`, with `dirTag = 1`
for L→H. Revision 2 kept the strings `sig/s2r` and `conf/s` while redefining `s` to mean `L`, which documents
the misreading instead of removing it. Zero crypto change, and `data/h2l` is the new label that lets either
side send bytes; the file-send direction travels in a control frame, never in the key schedule.

**Round 1 has its own ordering**, because `pk_i` does not exist yet: order by `pk_e`, and **abort on `pk_e`
equality** as well as on `pk_i` equality. Revision 2 reused the subscripts `pk_eL`/`pk_eH` under two different
orderings, which is round 1's transposition bug moved one round earlier. The round-1 schedule carries its own
label prefix and a `schedule: 'pair0' | 'pair' | 'session'` tag on `KeySchedule`, checked in `sealSig`, so
installing the wrong schedule cannot surface as a generic `auth_failed`.

### Device identity

A static P-256 ECDH key pair, non-extractable, in IndexedDB on first visit, plus a 32-byte display seed from
which the two-word handle derives locally. Device class is a coarse `phone | tablet | computer` from viewport
and pointer media queries — **not** the user-agent, which anti-goal 5 forbids.

### First contact: two rounds, and the capability behind the check

```
Round 1 — ephemerals only, ordered by pk_e, abort on pk_e equality
TH0  = SHA-256( utf8("beam/v2/pair0") || u8(len(rvId)) || rvId || pk_eLo || pk_eHi )
PRK0 = HMAC-SHA256( key = TH0, msg = ECDH(e, pk_e_peer) )
         → the pair0 schedule, which seals round 2 and nothing else

Round 2 — sealed under PRK0: static key, display material, modes. Ordered by pk_i; abort on pk_i equality
id      = SHA-256( u8(len(handle)) || utf8(handle) || u8(deviceClass) )
TH_pair = SHA-256( utf8("beam/v2/pair") || TH0 || SHA-256(round-2 transcript bytes)
                 || pk_eL || pk_iL || idL || pk_eH || pk_iH || idH || u16be(modes) )
IKM     = DH(eL,pk_eH) || DH(iL,pk_iH) || DH(eL,pk_iH) || DH(iL,pk_eH)
PRK     = HMAC-SHA256( key = TH_pair, msg = IKM )

Then: both confirmation tags verify → the SAS renders → the human check succeeds → and only then is
dk_self exchanged, in a control frame sealed under PRK.
```

**There is no third round, and an earlier revision's attempt at one is worth recording as a trap.** That
revision committed to `pk_i` in round 2 and revealed it in a round 3 after the check, to stop the key being
harvested by anyone who could reach the rendezvous. The schedule was **circular and could not be
evaluated**: `L`/`H` is defined by whose `pk_i` sorts lower, and two of the four `IKM` terms need the peer's
`pk_i`, but `PRK` is needed for the confirmation tags and the SAS, which must verify *before* the reveal. It
was the ordering bug of the revision before it, relocated one round later by the fix for it.

Dropping it is right rather than merely easier, because the doorbell fix already removed most of what it
bought: now that `devId_t` derives from `dk_self` and not from `pk_i`, a harvested `pk_i` is a device
**fingerprint**, not a ring-and-track capability. So the thing that must sit behind the human check is
`dk_self`, and it does. A round 3 would also have created a **reveal-and-run** attack: ordering within it was
unspecified, so an attacker that passes the check honestly — the handle-copy case below, or simply a stranger
walked through the ceremony — could wait for the victim's reveal, take `pk_i` *and* `dk_self`, and abort,
which is strictly more than the two-round flow leaks.

**What the two-round flow still leaks, stated rather than claimed away:** anyone who reaches the rendezvous
(a claimed code, an open discovery window, or the Worker operator substituting `pk_e`) can complete round 2,
read the peer's `pk_i`, handle and device class, and disconnect — indistinguishable from an abandoned pairing.
That is a permanent cross-network fingerprint for that device, and §2's "anonymous until paired" is qualified
accordingly. It is not a reachability capability and it is not a session key.

**Two definitions must be pinned before a single vector is generated**, because two implementations that
disagree produce different SAS values on every pairing with nothing to report why:

- **`SHA-256(round-2 transcript bytes)` is the concatenation of the two round-2 ciphertexts in `Lo`/`Hi`
  order** — the round-1 ordering, since `L`/`H` is not known until after decryption — and covers the
  ciphertext alone, not the wire frame. Round 2 is two messages that may be sent concurrently, so hashing in
  send order on one side and receive order on the other would otherwise diverge. A vector pins it.
- **`rvId` in `TH0` is 16 bytes, defined per path:** on the code path it is the six code characters' ASCII
  bytes, zero-padded to 16; on the doorbell path it is the `rvId` the knock carried. "The code" cannot be
  turned into a vector; the padded bytes can.

Six things in the schedule are load-bearing:

- **`IKM` terms are ordered by `L`/`H`, not by self and peer.** Written from each side's own view the two
  cross-terms transpose, the two devices derive different PRKs, and the two screens disagree *every time*. A
  product that regularly shows a mismatch trains people that the way through is to proceed anyway.
- **Round 1 has its own ordering and its own schedule.** `pk_i` does not exist yet, so round 1 orders by
  `pk_e` under distinct subscripts (`Lo`/`Hi`, never reused for the `pk_i` ordering) and aborts on `pk_e`
  equality as well. A third abort, same one-line family: **reject a peer `pk_i` equal to either ephemeral
  public in the transcript.** Cross-type reflection already fails closed, since the attacker cannot produce
  the confirmation tag without the matching private, but the check removes the class before any DH runs.
- **The four-DH `IKM` is kept at first contact, for a narrower reason than an earlier revision gave.** What it
  buys over an ephemeral-only `IKM` is resilience to **ephemeral-private compromise**: an attacker who later
  obtains both ephemeral privates but neither static private still cannot compute `PRK`, because `DH(iL,iH)`
  is in there — and with an ephemeral-only `IKM` they could, and `pairSecret` would fall out. Two extra ECDH
  calls for that is a good trade. But the old justification — "the cross-terms stop a holder of `iA`
  impersonating B to A" — is **false at first contact**, because a holder of `iA` simply runs the pairing as A
  with fresh ephemerals and there is no prior state to contradict it. That sentence belongs to the session
  schedule only, and §6's threat table scopes it there.
- **`TH_pair` commits to `TH0` and to the round-2 bytes**, so the check covers round 1 and round-2 framing. Without
  it a MITM passes round 1 through and tampers with round-2 framing — reorder, truncate, or replay a round-2
  blob from a concurrent pairing at the same `rvId` — and the tags still verify.
- **`id` is length-prefixed**, and its security value is limited, which the threat table now says. Binding the
  displayed handle stops a MITM *changing* it; it does nothing against an attacker who grinds a display seed
  (2048² ≈ 2^22, trivial) to *copy* a victim's handle and then pairs honestly, since both sides then compute
  the same `id`. The only control there is the UI duplicate rule, which cannot fire on the code path.
- **`modes` is a fixed-width `u16` bitfield** with a reserved `staged-identity` bit always set in v2, and any
  peer without it is rejected. A sorted list of variable-length mode strings is ambiguous concatenation in the
  very field added to prevent a downgrade, and nothing otherwise states that the staged flow is mandatory.
- **Key confirmation is mandatory and comes before the human sees anything**, exactly as `crypto.md` §4
  requires. Revision 2's "both press Accept" allowed a stored half-pairing and a **reflection attack** — echo
  a device's own keys back to it, every DH term becomes a self-DH it can compute, the tie makes both roles
  identical, and it pairs with itself into the nonce-reuse state above, with no second device involved.

Only after the check succeeds is anything stored: `pairSecret`, the peer's `pk_i`, the peer's `dk`, handle,
device class, and a local nickname slot. **Not** an auto-accept flag — that is granted later, from Settings
(§8). An abort at any point after the check burns the rendezvous, so a failed exchange is never a free retry
of the human check.

**The SAS is 40 bits** — 5 emoji from the 256-entry `spec/emoji.json`. A MITM wanting both screens to agree
must grind ~2^40 key generations inside the pairing window. The human channel on top of it is machine-exact on
the scan path and 15 bits on the picker path.

### Reaching a paired device

```
dk_self   = 32 random bytes, sealed to each peer after the check, rotated on a fixed cadence
devId_t   = HMAC(dk_self, utf8("beam/v2/dev") || u64be(epoch))[0..15]

                                  ── derived directly from pairSecret, its own exhaustive table ──
knockTag  = sign(pairSecretKey, utf8("beam/v2/knock")    || u64be(slot))[0..15]   slot = 10 minutes
kKnock    = sign(pairSecretKey, utf8("beam/v2/knockkey"))
rvId      = sign(pairSecretKey, utf8("beam/v2/rv")       || nonce16)[0..15]

knock     = knockTag || rvId || u64be(ts) || nonce16
            || HMAC(kKnock, knockTag || rvId || u64be(ts) || nonce16)
```

These three are **not** expand-label outputs and are not on the session table. A knock is what *starts* a
session, so nothing derived from the session schedule exists when one is built — `key("knock")` there would
need a `PRK_session` that requires fresh ephemerals and a completed handshake. They are direct `sign()` calls
on the non-extractable `pairSecret` key, which is also what makes them consistent with the keys-at-rest
paragraph below. `knockTag` and `kKnock` stay distinct derivations: one is looked up in a map, one verifies a
MAC.

**`pairId_t` does not exist.** Its only two uses were the knock lookup, now `knockTag`, and the `rvId` slot of
the session transcript — which must bind the rendezvous *actually used*, so it takes the real `rvId`. Deleting
it removes a daily-stable correlator from existence, which is better than rotating one.

**One `nonce16` serves both purposes**, deliberately: deduping it gives replay protection *and* `rvId`
freshness, and nothing leaks because `rvId` derives from it and both are on the wire. The dedupe store is per
pair and must survive a reload. Because a replayed knock costs a fresh object and a wake against the §3.5
counter, `pair:` objects are capped per pair per slot.

**The responder recomputes `rvId` from `nonce16` and `pairSecret` and aborts on mismatch** rather than trusting
the field. Only the legitimate peer can forge the MAC, so without the recomputation a *paired but malicious*
ringer could name an arbitrary object — a `dev:` or `code:` name, or one name handed to two victims so they
land in the same object. The `pair:` prefix is applied in client code and never carried in the knock.

`epoch`, `slot` and `ts` all come from the **server's** stamp, never `Date.now()` (§3.10).

**The knock carries a short-lived tag.** It travels in the clear to a doorbell whose name is stable for an
epoch, so a per-pair identifier that were also stable for a day would hand the server `(devId_t, pair, ringer
IP, time)` on every send — and since every send rings, one day of logs would enumerate each device's pairs and
their locations. That is a *better* graph source than the per-pair sockets §4-B was rejected for, and "nothing
polls" constrains the client, not the observer. `knockTag` rotates every 10 minutes (±1 slot accepted), and
the receiving device precomputes one map of N entries per slot, so the lookup stays O(1) and the edge
identifier expires in minutes.

**The knock is authenticated and nothing happens before it verifies.** The object holds no secret, so it
relays the frame to every attached socket; the device looks up the single pair `knockTag` names, verifies the MAC under `kKnock`, recomputes `rvId`, rejects a
`ts` outside ±1 slot, dedupes `nonce16`, and performs **no ICE gathering, no UI and no sealed-channel setup
until it verifies**. Without that last rule an unauthenticated knock makes the victim's browser emit its ICE
candidates to a stranger — an IP-disclosure oracle for anyone who can reach the doorbell. Verified knocks are
rate-limited per pair per minute.

**Signalling does not happen on the doorbell.** A doorbell socket sends one knock and is closed, so the knock
carries `rvId`, and both peers then meet at a third name space, `pair:<rvId>`, for SDP and ICE. `rvId` is
derived from `pairSecret` and a nonce — **never chosen freely by the ringer** — so a party who observes a
knock cannot squat the signalling object, and the responder recomputes it rather than trusting the field.

**A peer can squat your doorbell, and that is not fixable with the frozen primitives.** `dk_self` is shared
with every peer, so any peer can attach a socket to `dev:<devId_t>` and receive knocks other peers send you.
It cannot complete a session — it has no `pairSecret` for those pairs — so confidentiality holds. What it gets
is a feed of the knocks sent to you and each ringer's IP. The name *is* the capability; there is no signature
primitive and no server-side secret to bind it to.

**A knock is therefore relayed to every attached socket**, with a small cap on attachments and a cap on
relayed knocks per object per slot. Relaying to only the longest-attached socket — which an earlier revision
specified — converts an accepted information leak into a denial of service: a squatter attaches the instant
the epoch turns while the device re-attaches at a *jittered* offset, so the rule systematically hands the race
to the attacker, who then receives every knock while the device receives none for the whole epoch. Relaying
to all keeps correctness — only the real device can verify the MAC — and leaves the leak that was already
decided as stated-not-closed. **Rotating `dk_self` is the only remedy**, which is the real justification for
rotation existing at all.

**Rotation is jittered, and the device keeps serving `e−1` until it re-attaches.** An unjittered rollover
would move every device in the world to a new name at the same instant — the thundering herd §3.8 warns
about, against a daily counter, perfectly predictable. The re-attach offset within the overlap window derives
from `dk_self`, so it is stable per device and spread; and because the old name is still served until then,
there is no window in which the device is absent.

**Forget revokes ringing immediately**, before any rotation: the pair is dropped locally, so a forgotten
peer's knock fails at the `knockTag` lookup. That is what makes a local-and-immediate Forget plus a slow
rotation cadence correct rather than a compromise. What rotation adds is ending the squat and the presence
oracle — and since a Forget is usually prompted by exactly the behaviour those enable, up to 30 epochs of
retained capability is too long to be the only option. Settings therefore carries **Rotate now**, which reuses
the rotation path, with the honest warning that any device not reconnecting before the grace ends must be
re-paired.

**`dk_self` is the one long-term secret that must stay exportable**, because it is re-pushed on every
rotation. It is therefore the one persistent secret same-origin script can exfiltrate — recoverable by
rotation, so not a blocker, but it belongs beside the honest `pairSecret` claim rather than unsaid. A *peer's*
copy of a `dk` is stored as a non-extractable HMAC key, because it is never re-exported.

`sideTag` is **deleted**. It existed to distinguish the two sides of a per-pair object, that object is gone,
and it authenticated nothing anyway: a peer holds `pairSecret` and your `pk_i`, so it could compute your
`sideTag` as easily as its own. Unrotated, it would also have been a stable cross-epoch correlator defeating
every other rotation.

### A later transfer between paired devices

No human step and no code. Fresh ephemerals, the same transcript shape under the distinct label
`beam/v2/session`, with the **`rvId` actually met at** in the `rvId` slot and `pairSecret` as the HKDF salt. Now the salt is a full
256-bit secret, so `crypto.md` §4's authentication argument genuinely applies. **This is the only place it
does. At first contact the PRK is unauthenticated and the human is the sole authenticator** — stated plainly,
because revision 1 implied otherwise.

### Keys at rest

`pairSecret` is stored as a non-extractable HMAC-SHA-256 `CryptoKey`, and HKDF-Extract runs as
`sign(pairSecretKey, IKM)` — a signature change to `hkdfExtract`, no new primitive, since `kdf.ts` already does
`importKey → sign`. The honest claim, which revision 2 overstated in the same paragraph where it scolded
revision 1 for an overclaim of the same shape: this prevents a **portable copy** of a pair made in a past
session, and nothing more. Injected script can still `sign()` with the stored key and impersonate the device
live, and during a ceremony the PRK is raw bytes in the worker regardless. Storing non-extractable
`CryptoKey`s in IndexedDB is a platform assumption; the builder verifies it on all four target browsers and
the design has no fallback, which is stated rather than hidden.

### Threat model

| Threat | Answer |
|---|---|
| Server substitutes keys at first contact | The human check: machine-exact by camera, 15 bits by picker, one attempt per code. The PRK itself is unauthenticated |
| Server substitutes keys in a paired session | `pairSecret` as salt, 256 bits |
| Harvesting static keys from a rendezvous | Commitment in round 2, reveal in round 3 behind the check |
| Attacker copies a peer's handle | Partially mitigated only. `id` stops alteration, not copying; the UI duplicate rule is the control and cannot fire on the code path |
| Reflection / self-pairing | Abort on `pk_e` **and** `pk_i` equality; mandatory confirmation |
| Role confusion → nonce reuse | `L`/`H` normative, labels renamed, `data/h2l` exists |
| A former peer rings or tracks you forever | `dk_self` rotates on Forget; reachability is revocable and no longer tied to identity |
| Unauthenticated knock → work amplification, ICE disclosure | One fixed authenticated frame, O(1) lookup, socket closed after one, nothing happens before verification |
| One attacker exhausts the account-wide quota | Per-connection buckets raise the cost; **not solvable on the free plan** (§3.5, §15 q5) |
| Clock skew → silent unreachability | Server-stamped epoch; a client refusing to attach if its clock is off by more than one epoch |
| Stolen or XSS'd device | A thief or injected script impersonates that device to every paired peer, from anywhere. Only each *peer's* own Forget helps, so Forget exists on both sides and auto-accept never survives a re-key |
| Cross-network correlation | Doorbell and pair names rotate per epoch; nothing polls; residuals stated in §5 |
| Forward secrecy | A passive attacker holding **both** the static key and the pair secret still cannot open a recorded session: `IKM` retains `DH(eL,pk_eH)` |
| Ephemeral-private compromise | `DH(iL,iH)` in `IKM` means an attacker who later obtains both ephemeral privates, but neither static private, still cannot compute `PRK`. This is what the four-DH buys at first contact |
| A holder of `iA` impersonating B to A | Stopped by the cross-terms **on the session schedule only**. At first contact it is not stopped at all: such an attacker simply runs the pairing as A with fresh ephemerals, and the human check is the sole authenticator |

## 7. The ceremony, designed

### Primary: scan

**One initiator screen serves both paths.** The initiator shows the QR *and* the five symbols with their
names, together, permanently — it does not need to know which path the answerer chose, so there is no
negotiation message, no branch in the sender's state machine, and a peer who turns out to have no camera needs
no re-navigation. Object column: `.c-qr` (light tile, `min(208px, 100%)`, `uqr` at error-correction M, already
built) above `CodeEmoji` with names. Stage "Waiting", track `glint`, far node `empty`, one ghost "Start over".
Because phone-scans-laptop is the comfortable direction, the copy says to show the code on the bigger screen.

**The QR payload is `beam2:<rendezvous id>:<transcript hash>`** and nothing else, so a bystander who
photographs it learns nothing and can do nothing. That payload is also what makes the three outcomes
decidable, which they must be, since a camera sweeping a café sees arbitrary codes:

1. **Not a Beam QR** → ignore, keep scanning, no message, nothing burnt.
2. **A Beam QR for a different rendezvous** — your other tab, yesterday's code, the person beside you →
   "That's a different code", keep scanning, nothing burnt.
3. **A Beam QR for *this* rendezvous whose hash is not the expected one** → the MITM signal → mismatch
   screen, rendezvous burnt.

**Camera permission is requested from an explanation, never cold.** `getUserMedia` needs a user gesture and a
denial is sticky per origin, so a cold prompt would permanently remove the primary path for that user. The
screen is `pair.scan.title`, `pair.scan.lead`, a 48 px primary **"Use the camera"** that calls
`getUserMedia({ video: { facingMode: 'environment' } })`, and `pair.scan.instead` as a ghost. **A camera
failure or denial does not burn the rendezvous** — only a mismatch, an "It's not here" or an expiry do — and
that must be stated, because reading those paragraphs together invites the opposite.

While scanning: the video in a `--b-radius-inner` frame, `object-fit: cover`, `playsinline`, `muted`, a static
corner frame and **no sweeping reticle** (a laser line is the trend default and `motion.md` permits nothing but
the beam). jsQR is **lazy-imported** like `uqr`, because the 80 KB initial-JS budget in `.size-limit.json` is
not negotiable, and runs at **4 fps on a 320 px downscale** — a full 640×480 decode is 10–30 ms, a long task at
30 fps for no benefit. Tracks are stopped on unmount, on Cancel and on success; a camera light left on after
pairing is its own bug report. After 30 s with nothing valid, offer the picker without failing anything.

### Fallback: tap the symbols

The answerer is asked for one position at a time and taps what it heard, from eight candidates drawn from
`spec/emoji.json`, regenerated per step. Three rules an implementer would otherwise guess wrong, so they are
normative and the count goes in `spec/params.json`: the eight must be **distinct from one another**; the true
symbol's **index among the eight is uniformly random per step**, or position bias beats 1/8; and the SAS may
legitimately **repeat a symbol** (~3.9% across five draws from 256), so candidates must *not* exclude symbols
used in earlier steps — doing so would make the true symbol absent and send an honest user to "It's not here".

**The rule that decides everything: never validate a position as it is tapped.** The answerer's device knows
its own SAS, so per-step feedback is an oracle — tap until it goes green, eight tries a position, full bypass.
All five are collected, compared once, and fail whole. Slots may be edited with Back before the fifth tap,
which is not an oracle because nothing is validated.

At 375 px: content 343, sheet inner 303. Candidates are a 4 × 2 grid, `repeat(4, minmax(0, 64px))` with
`--b-space-2` gaps = 280 px. Each cell is a 64 × 104 px `<button>` — the existing `.c-sas li` tile, glyph
`aria-hidden`, spoken name under it at `--b-fs-meta` 14 px, which is the floor `CodeEmoji` already uses — far
over the 44 px touch minimum and clearing 2.5.8 with no spacing exception. Five small slots above show what
has been entered (~56 px); one ghost 48 px control below. Total ~430 px under the header: fits 375 × 667, as a
bottom sheet under 600 px per `components.md` Dialog.

`<ul role="list">` of `<li><button>`; a button's content model forbids a nested list, so tile and name are its
children. DOM order equals visual order. Tab through the eight, Enter activates, then Back, then the escape. No
roving tabindex and no arrow-key grid. Focus moves to each step's `<h1 tabindex="-1">` — one announcement, a
focused heading described by its lead, no `aria-live`, per `review.md` M12 — with no ring. Steps rise with the
existing `[data-reveal]` 70 ms stagger. No countdown, no auto-advance.

A screen reader hears, per step, the heading, the lead and eight names; the user stops at the name it heard, so
~4 s expected and ~8 s worst case per position, 20–40 s for all five. That is less than the 25–40 s it would
take merely to *hear* eight rows of five before deciding in the rejected select form.

**There is no "They match" button and no one-tap exit.** The escape is "It's not here", reachable at any
position — which is not an exit from reading, because you have to have read a symbol to know it is absent.
Either failure path lands on the mismatch screen: BeamLine `error`, nothing stored, **the rendezvous burnt**,
and no retry on that screen. The way forward is the other human minting a new code, which is a cost no script
can pay.

**The fifth tap commits, and a mis-tap there burns the rendezvous.** That is correct by construction — a
review step before submitting would be a confirm button in disguise — but it is a decision rather than an
oversight, so the last step's lead says so ("This is the last one.") and the cost is recorded here. Positions
one to four stay editable with Back.

### The attempt budget

Keyed on what an attacker cannot mint. Revision 2's "3 per peer `pk_i` per hour" is **deleted** — at first
contact `pk_i` is ephemeral and attacker-chosen, so a new key per attempt reset the counter and only the
per-device limit bound, giving ~98% success per hour.

1. **One ceremony per rendezvous code.** A mismatch, an "It's not here" or an expiry burns it, and a code is
   minted only by a human action on a victim device.
2. **Per responding device: 5 first-contact ceremonies an hour, 20 a day**, counted locally in `meta` and
   server-side per connection, regardless of peer. On the picker path that is 5 × 3.1×10⁻⁵ ≈ 1.5×10⁻⁴ an hour.
3. **Per /64-normalised requester IP hash, per room** for the network path — the only attacker-side identifier
   that costs money to rotate — with uniform failure responses and a required new WebSocket after each
   failure.
4. **One pending request at a time**, and a declined requester blocked for the rest of the window.

## 8. The rest of the experience

v1's language holds: warm carbon night, one sodium-amber accent, the BeamLine as the single status object, no
spinners, one statement per screen, real numbers in tabular numerals.

### Home

```
┌──────────────────────────────────────────────┐
│  Beam                              Settings  │
│  ◉ ──────────────────────────────────── ◉    │  ← the one BeamLine
│                                              │
│  Send a file to a device you trust.          │
│  No account, nothing stored, nothing         │
│  installed.                                  │
│                                              │
│  Your devices                                │
│  My phone            phone · today           │
│  Studio Mac          computer · 3 Nov        │
│                                              │
│  [ Choose files ]                            │
│  [ Show a code ]    [ Find a device nearby ] │
└──────────────────────────────────────────────┘
```

One statement, your devices, one primary action, and the two ways to meet a new device as **ghost buttons in
the actions group**. The network opens its own screen: §3.1 says the network is never a trust signal, so making
it a screen boundary is the only treatment that cannot be misread — and at 3 paired against 12 on the network,
one combined list would give the untrusted group four times the area of the trusted one, which is anti-goal 2
delivered on a timer.

It is a **button, not a row**. On home, tapping a row means "send to this trusted device"; a row-shaped
"find a device" would be one affordance with two consequences, the second of which crosses the trust boundary
— and placed below the primary and three rows it sits ~400 px down a phone screen, buried for the one case
that grows the product.

**Rows carry no track and no node.** Name, a meta line, a state word. An earlier revision gave each row a
miniature BeamLine, which broke three locked rules at once — `components.md` makes it a singleton, its near
node is *always* amber, and `b-beam-draw` animates the amber fill, which in this system means bytes moved — so
3 paired plus 12 nearby meant 15 amber nodes beside one amber button, 12 looping glints against `motion.md`'s
one-rAF budget, and 12 pulsing dots under reduced motion. Replacing it with a neutral 4 px track was still
wrong: identical in every row, always, it is ornament with no data behind it, exactly what the decorative dots
were cut for. **The beam lives in the header, where it means something.** Pairing in flight is the word
"Pairing…".

The meta line is one format — `phone · 3 Nov`, mid-dot per `copy.md` §1, 14 px `--b-text-3` — because an
unspecified row invites every implementer to invent one. Dates need the new `copy.md` format row: day plus
abbreviated month, "today" and "yesterday" for the last two days, tabular numerals. Three features depend on
it.

Handle and class always render; hover-only disclosure means every row is anonymous on a phone until the tap,
and the tap is the action. Rows are `<ul role="list">` of `<button>`. Headings are **sentence case** —
`design-system.md` §4 forbids uppercase labels, §9 excludes eyebrows, and `review.md` finding 9 removed one for
reading as decoration. The header's right side is a ghost compact button per `components.md` Shell, at
`--b-control-sm` 36 px on fine pointers and **48 px on coarse**; there is no gear in the locked 24-icon set.

Once a pair has a nickname, the nickname is the row's name. It never leaves the browser, and it is the whole
answer to anonymity versus usability.

**A running transfer owns the screen**, as in v1, so home is never shown mid-transfer and the header BeamLine
stays the single `role="progressbar"`. Two progress indicators for the same bytes would reintroduce the
triple-announcement problem `review.md` M12 exists to kill.

**Drag anywhere**: on drag-over a row takes a `--b-beam-tint` background over `--b-dur-fast` and **keeps its
height**. `motion.md` §3 permits animating `transform` and `opacity` only — fifteen rows each growing 8 px
would shift the list 120 px mid-drag under fifteen simultaneous height transitions.

### At zero paired devices

```
┌──────────────────────────────────────────────┐
│  Beam                              Settings  │
│  ◉ ──────────────────────────────────── ○    │  from "This device"/"Ready",
│                                              │  to "No devices yet"/"Pair one to start",
│  No devices yet.                             │  node empty, track rest, no stage label
│                                              │
│  Open this page on your other device, then   │
│  show a code on one of them. It takes about  │
│  twenty seconds, once.                       │
│                                              │
│  [ Show a code ]                             │
│  [ Enter a code ]   [ Find a device nearby ] │
│                                              │
│  Asleep, politely.                           │  ← the one dry touch, empty state only
└──────────────────────────────────────────────┘
```

Requirements, not pixels: **no "Your devices" heading** over nothing — the heading arrives with the first row.
A statement, not a counter: `h1.t-stage` focused on mount with the lead as its `aria-describedby`, per
`components.md` StageHeader. The lead carries the sentence nobody thinks to say *and* the honest cost, because
this is the one screen where the ceremony's price should be stated before it is paid. **"Choose files" is
absent, not demoted** — there is nowhere to send — and "Show a code" is the primary; that is a flow rule, so it
needs a screens row and a flow test. Exactly one dry touch, permitted here by `copy.md` T3 (idle, empty and
done only, never near the symbols or an error) and nowhere else on home.

### The network screen

Its own screen, with the window control, the list, and the cap behaviour. **The window controls only whether
*you* are listed; reading the list is never gated.** Revision 2 gated both with one switch, which meant two
strangers each needed a window open simultaneously — so one had to say out loud "open Beam and tap visible,
now", which is the out-of-band human step v2 claims to remove, and at that point reading six characters is
easier and has none of the NAT ambiguity. Split, it is back to one tap for the person who wants to be found and
no coordination for the person looking.

The closed state has a real control, which revision 2 lacked entirely — the first screen every user sees had no
affordance for the headline feature. The countdown is `mm:ss` per `copy.md`. A pending request pauses it;
anything in flight finishes. Over the cap (proposed 24) the screen shows the most recent joiners and says so —
**no find-by-handle**, which revision 1 proposed and revision 2 kept: it is a handle-enumeration oracle
answering "is this handle on this NAT?" for anyone inside a window, which leaks what "anonymous until paired"
promises not to.

### Sending, and auto-accept

Pick files, pick a device, done. The receiver sees count and size — never a thumbnail, which would mean bytes
before consent — with Accept and Decline, then the v1 transfer screens run untouched.

**Auto-accept** is offered **after** the first successful transfer, on the done screen, **only where a
directory handle was actually granted**, worded as what it does: "Save files from {name} straight to {folder},
without asking." It is granted and revoked in Settings, **never during the ceremony**, where the user is being
rushed through a security check. Revision 2 set it at pairing time with no copy, and promised a capability most
platforms do not have (§3.13) — so where no picker exists the pair row reads "This browser always asks before
saving", and §2's measure says desktop Chromium.

One boolean is not enough for a remote write primitive. Scoped: a **Beam-created subdirectory**, never a
user-picked root — so the copy says "into your Beam folder" rather than naming a folder the user never chose;
**never overwriting** (a collision takes a suffix); per-file and per-day size caps; a **persistent visible
record of auto-accepted arrivals**, because "zero interaction" must not mean "zero knowledge"; and a **30-day
expiry renewed by any successful auto-accepted arrival**, surfaced in Settings as a date ("Saves without
asking until 22 Dec"). Renewing on an *interactive* accept — which an earlier revision specified — can never
fire, because an auto-accept pair has no interactive accepts by definition, so every grant would have expired
at day 30 and the renewal would only have worked for pairs that did not use it.

**No extension or dotfile filter.** An earlier revision refused executables and dotfiles as a usability
guard; that breaks the lossless contract. v1's engine treats a write failure as fatal, so a write-time refusal
either silently drops a file the sender was told was sent — the one thing this product must never do — or
fails the whole transfer near the end for a reason the sender never consented to. It is also theatre: it
misses `.zip`, `.dmg`, `.pkg`, `.scpt`, and nothing in a downloads folder executes itself. The real controls
are the subdirectory, the no-overwrite rule, the caps and the record. If a filter is ever wanted it must be a
**manifest-time decline with its own error code the sender sees**, before a byte moves.

**A doorbell re-key does not touch auto-accept.** It is a local destination permission scoped to the pair
identity, not to the reachability key. Coupling them — as an earlier revision did — meant forgetting an old
laptop made your phone start asking again, with no message and no discoverable cause.

v1's sinks carry over, but their safety argument does not: there, every write was preceded by human consent.

### Settings

Your handle with regenerate. Paired devices with last-used dates, auto-accept, per-pair **Forget** (which
re-keys `dk_self` and pushes to the rest), **Forget all**. The BYO-TURN field. The capability summary — here,
not in front of the product, because revision 2 put a wall of caveats between the user and their first
transfer. A plain statement of what the service can see.

### Losing a pairing

iOS clears script-writable storage after **a week with no visit to Beam** (§3.12) — so an active user never
loses a pairing, and an occasional user loses them together. The honest sentence is "if you go a week without
opening Beam on an iPhone, you pair again", not a weekly tax. The list stops lying either way: a pair not seen
for seven days shows its last-seen date rather than "offline".

Recovery is **re-pairing each device** — one check each, with the ceremony that already exists. An earlier
revision's handoff feature is deleted; §14 says why.

Two consequences of that being the only recovery path, both needing copy and a screens row:

- **A recovered browser has a new static identity key**, so a peer cannot tell it is the same device and every
  recovery leaves a dead "My phone" beside the live one, separated only by a date. Rule: on a successful pair
  whose nickname collides, the new row takes the nickname and the old one is offered for Forget inline —
  "There's an older My phone, last seen 3 Nov — forget it?" Otherwise litter accumulates on exactly the
  platform §3.12 names.
- **A lost device leaves zombie rows on every peer**, since the peer's stored `pk_i` and `dk` are dead and
  nobody is told. A ring that fails for seven days offers Forget on the peer's side, rather than showing
  "offline" forever.

## 9. Copy

`copy.md` is binding verbatim and gets a pairing and discovery section **in MC, before implementation**.

Two reuses revision 2 proposed are impossible, because the existing strings are verbatim-binding and would
ship a false statement: `already_claimed` reads "This link was already opened… ask for a new link" in a product
with no links, and `connect_failed_relay_off` says the relay "is switched off right now", promising a temporary
condition where §3.3 makes it permanent. Both need new keys.

The ceremony's strings, in the locked voice (sentence case, one fact a sentence, no "must match", no alarm, and
no dry touch anywhere near the five symbols per T3):

| Key | String |
|---|---|
| `pair.scan.title` | Scan the other screen |
| `pair.scan.lead` | Your camera checks the symbols for you. Nothing leaves either device. |
| `pair.scan.use` | Use the camera |
| `pair.scan.instead` | Tap the symbols instead |
| `pair.scan.noCamera` | Beam can't use the camera here. Tap the symbols instead. |
| `pair.scan.otherCode` | That's a different code |
| `pair.show.title` | Show this to the other device |
| `pair.show.lead` | They can scan it, or you can read the five symbols out loud. |
| `pair.show.device` | It says it's {name}. |
| `pair.pick.title.1`–`.5` | Which one is first? / second? / third? / fourth? / fifth? |
| `pair.pick.lead` | Ask them to read it out. Tap what they say. |
| `pair.pick.lead.5` | Ask them to read it out. This is the last one. |
| `pair.pick.progress` | Symbol {n} of 5 |
| `pair.pick.absent` | It's not here |
| `pair.mismatch.title` | The symbols don't match |
| `pair.mismatch.body` | Nothing was paired and nothing was stored. Ask them to show a new code. |
| `pair.done.lead` | {name} is on your list now. You won't do this again. |

Note the title states the act, never the actor — "Pair with Amber Kite?" leads with an attacker-chosen string
and is the pattern `review.md` B3 closed as a Blocker. The handle goes in a meta line: "It says it's {name}."

Also new: network empty; network empty but paired devices listed; over cap; window started and expired;
incoming and outgoing request; paired; incoming transfer; auto-accept grant, revoke, expiry date and the "this
browser always asks before saving" state; handle regenerate; forget and forget all; at capacity (two states,
§10); no direct path; pairings lost; the duplicate-device prompt; the zombie-pair Forget offer; code entry and
expiry; rate limit; BYO-TURN. **Every user-facing string lives in the table with a key** — §8 quotes none
inline, because `copy.md` is verbatim-binding and an inline string with no key is the drift CLAUDE.md rule 7
exists to stop.

**The incoming pair request is an `AllowPrompt`**, not a screen: native `<dialog>`, `role="alertdialog"`,
**initial focus on the title and Esc to decline** per `review.md` finding 4 — otherwise Enter on a surprise
dialog pairs a stranger — the title stating the act, the handle in a meta line, one pending request at a time
per §7. It needs this because a visibility window persists, so a request can land while the user is on home or
mid-file-picking rather than watching the network screen.

## 10. Abuse, capacity, failure

| Risk | Control |
|---|---|
| Quota exhaustion by one attacker | Per-connection token buckets inside the object; the one free Cloudflare Rate Limiting rule keyed on the `/ws/dev/<devId_t>` path segment; and **a manual kill switch** — an owner-flipped env var or KV flag that disables discovery while leaving transfers working. Not an automatic budget guard: there is no runtime API for remaining account quota, and the GraphQL Analytics API needs a token, an outbound `fetch` (banned in the DO tree), is capped at 300 queries per 5 minutes and lags real usage. Not solvable on the free plan (§3.5) |
| **Two** capacity failures, not one | Over the *Worker's* daily requests: Error 1027, the Worker does not run, assets still serve, and the client reads a failed upgrade. Over a *Durable Object* limit: the Worker runs fine and the stub call throws, so the handler catches it and returns a distinct status plus a machine-readable code. Two rows, two e2e tests. Revision 2 had one, and since duration binds first, its single test would have passed while the real failure showed a generic error |
| A crowded NAT | Most recent joiners, no wall, no enumeration oracle |
| Pairing spam | §7's budget |
| Code guessing | 6 characters, Crockford base32 minus `I L O U` (30 bits), 10-minute life, single claim, per-IP limit, uniform failure |
| Symmetric NAT, no relay | A new error key naming the cause, "try the same network", the BYO-TURN field |
| Same Wi-Fi, different rooms | Its own state: the network list empty while paired devices are listed, said in one sentence with the code as the way forward. The first failure a normal user hits |
| Pairings lost | Last-seen dates on both sides; re-pair by code |
| Stale presence | Pushed `lastSeen` in every roster, aged locally; the ring handler answers `offline` rather than hanging |
| Reconnect storms | Jittered exponential backoff, mandated |

## 11. Accessibility

Buttons, not a listbox. Handle and class always visible. The scan path needs no human comparison at all; the
picker path works entirely in spoken names at both ends, which is strictly better for low vision and colour
blindness than any visual match — and is why `spec/emoji-names.json`, which already exists, is load-bearing
rather than a nicety. Focused headings, no `aria-live`, visible focus, 2.5.8 clearance, reduced-motion paths
that are designed rather than disabled. English-only. axe in e2e.

## 12. Sequencing

**Riskiest assumption: whether a Durable Object wake bills until it hibernates.** It decides between ~7,000
and ~570 daily users, and the docs contradict themselves.

**Two throwaway spikes before MC, neither needing the retag.** (1) A deployed Worker, one `RendezvousDO`, no
crypto, no UI: N simulated tabs hold hibernating sockets with auto-responded keepalives. It measures **GB-s per
wake** (with a variant sending one real message every 9 s to confirm the pinning cliff), the 20:1 question,
Cloudflare's idle-disconnect threshold, and the current local `CF-Connecting-IP` behaviour. (2) Reusing
`bench/dc-throughput.html`, direct-ICE success between two real mobile networks — the number §15 q4 should be
decided on.

**MC** — the contract commit (§0).

**M1 — the first vertical slice: two tabs on one machine pair by code and move one file.** Not the network
list, which needs the injectable IP source. Order: vectors → `engine/{kdf,handshake,aead}` → `identity/` →
`RendezvousDO` + `/ws` → `pairing/` → **both** ceremony paths → minimum UI → the first two-context Playwright
spec. The scanner is M1, not M4: it is the primary path, and shipping the fallback first trains every early
user on the slow one.

**The scan path can only be end-to-end tested on Chromium.** Fake camera streams need
`--use-fake-device-for-media-stream` / `--use-file-for-fake-video-capture`, and Firefox and WebKit have no
equivalent while `make e2e` runs Chromium and Firefox (plus WebKit on the Mac). So: the scan spec is
Chromium-only with `test.skip` and a stated reason, the picker path is tested on all three, and the jsQR
decode function gets a unit test against a fixture PNG so the decoder is covered everywhere. Stated here
because otherwise it surfaces mid-M1 as a CI failure that looks like a bug.

**M2 — the network screen.** `RoomDO`, /64 hashing, the epoch rule, the window, roster pushes, caps.

**M3 — reach anywhere.** Doorbells, `dk` distribution and re-key, knock verification, the paired list with
last-seen, send-time ringing.

**M4 — the edges.** Settings and trust, Forget and Forget all, auto-accept with its scope, both capacity
states, the no-direct-path error, drag-anywhere, axe and visual baselines, about/legal/abuse-contact.

**~90–110 plan tasks, about double the 57 that got v1 here**, and v1 already had its engine. Largest
understatements in revision 1: the flows rewrite (~80 transition tests), the UI (~14–18 tasks with no prototype
where every v1 UI task had one), and "the one textual change is `beam/v1` → `beam/v2`" (six files, four changed
signatures, a regenerated Go reference, six vector files, and the one change where a mistake is silent and
total).

## 13. Left to the builder

### 13.1 Decisions in MC

1. **DO testing.** `@cloudflare/vitest-pool-workers`, which is the only thing that tests the hibernation
   contract: `evictDurableObject(stub, { webSockets: "hibernate" })` tears down the instance and resumes
   hibernatable sockets. Run with `--max-workers=1 --no-isolate`, because WebSockets with Durable Objects are
   documented as unsupported under per-file storage isolation. My earlier instinct — hand-write a fake — was
   backwards: a fake pins the author's model of hibernation, which is precisely the undocumented thing the
   whole budget rests on. Keep a hand-written fake only for the client-side `SignallingClient`. And note
   `wrangler dev --remote` has been **removed**, so the smoke test is a preview-environment deploy.
2. **Local development.** `wrangler dev` plus Vite with HMR, and the injectable IP source (§3.11) without which
   neither local dev nor CI can exercise a room.
3. **Deployment and rollback.** `wrangler.toml`, preview and production, `new_sqlite_classes` for both classes,
   the static room secret. A Worker deploy is instant and global, so a bad pair-store schema change breaks
   every stored pairing at once with no server-side data to repair from: versioned IndexedDB with
   forward-compatible reads, and re-pairing as the escape hatch.
4. **Observability with analytics declined.** Workers Logs, Tail Workers and DO metrics are not analytics.
   Which are on, retention, and how the owner learns discovery is failing — the blind spot §15 q3 names.
5. **Licence and legal.** No repo `LICENSE`; terms, a privacy statement (the §5 table is its honest draft), the
   abuse contact, and attribution for three bundled Fontsource families and four runtime dependencies.
6. `SEC-TT` depends on the deleted `server/internal/web` for Trusted Types and must be re-pointed at
   `_headers`.

### 13.2 Ordinary latitude

The `setWebSocketAutoResponse` payload; the two 2048-word lists; IndexedDB migration mechanics; a cap on
accumulated pairings; the exact token-bucket constants, all into `spec/params.json` under
`room`/`code`/`pair`/`budget`.

## 14. What the reviews overturned

Recorded so nothing silently reverts.

**Revision 1 → 2.** `IKM` cross-terms transposed, so no two devices could ever have agreed. Roles undefined
after deleting slots, giving AES-GCM nonce reuse. The static key sent in the clear. The displayed handle
unbound. Key confirmation dropped, enabling a reflection attack. Per-pair sockets linear in pair count, and the
pair-set announcement linking a device's networks. Timers inside Durable Objects. "Keepalive pings are free."
Rows written on an unauthenticated path. IPv6 /128. The capacity screen served by the thing at capacity. The
`/ws` same-origin guard lost in the port. No own-device tier. Compare-and-confirm. A 2D node field. An
always-on room. "The engine survives unchanged."

**Revision 3 → 4.** The three-round handshake, **deleted as unevaluable**: `L`/`H` and two `IKM` terms needed a
`pk_i` that round 3 had not yet revealed, which was revision 2's ordering bug relocated by the fix for it.
Dropping it is right rather than easier, because severing `devId_t` from `pk_i` had already turned a harvested
static key from a capability into a fingerprint — and round 3 had created a reveal-and-run attack that leaked
strictly more. `dk_self` re-keyed on Forget, which would have orphaned N−1 pairings whenever two devices were
never online together — rotation is now a long fixed cadence and Forget is local and immediate. `pairId_t` in
the clear inside the knock, a better pair-graph source than the per-pair sockets §4-B was rejected for — now a
10-minute `knockTag`. The post-knock signalling path, unstated and load-bearing — now the declared
`pair:<rvId>` name space with `rvId` derived from `pairSecret`. One-knock-per-socket presented as a quota
control when it leaves wakes per object unbounded. Cloudflare Rate Limiting credited with bounding message
volume, which it cannot see. An automatic account budget guard, which has no runtime API. The design constant
phrased per-event rather than as a sustained rate, which would have forbidden correct designs. The neutral row
track, ornament in every row but one. Rows growing 8 px on drag-over, which `motion.md` forbids. The network as
a row-shaped action sharing a shape with "send to this trusted device". An extension filter that would have
broken the lossless contract at write time. An auto-accept expiry whose renewal could never fire, and one that
a doorbell re-key silently revoked. The missing screens table, the missing QR taxonomy, the cold camera prompt,
and the keepalive interval filed as "ordinary latitude" when it is worth more headroom than every structural
change in revision 3 combined.

**Revision 2 → 3.** Compare-and-select, rejected now for failing open rather than for `N` — and my argument
against it was itself a category error, recorded in §4-C. The static key still harvestable behind one
unauthenticated DH, now commit-and-reveal. The doorbell named from the static key, an unrevocable permanent
capability, now a rotatable per-pair secret. `TH_pair` not committing to `TH0`. Round 1's ordering undefined.
`sideTag` deleted as security theatre and a correlator. Client-clock epochs. The unauthenticated knock and its
ICE oracle. "Two sockets, flat" false the moment a paired list polls presence — presence polling now forbidden
and live paired-presence an explicit non-goal. The rotating-secret object, deleted. CSP in Worker code, which
broke the capacity story beside it. One capacity state where there are two. `no-restricted-globals`, which
catches almost none of what §3.17 bans. The "miniature BeamLine per row". Hover-only labels. Uppercase
headings. The gear icon. A window that gated reading as well as being listed. Find-by-handle as an enumeration
oracle. Auto-accept as a bare boolean set mid-ceremony and promised on platforms that cannot do it.

**The handoff feature, deleted.** It contradicted the non-extractable-key fix one section earlier — a
non-extractable `CryptoKey` cannot be exported, so the pair list could not be carried anywhere — and as a
feature it was the highest-value, easiest-to-socially-engineer action in the product: "open Settings, read me
the code" hands over every pair secret, with silent write access to every auto-accept peer, no revocation and
no notice to the peers. The accessibility property I was most pleased with, that the ceremony works over a
phone call, *was* the attack. Re-pairing by code costs a three-device user about a minute in a rare event.

**Where revision 1 was right and revision 2 regressed it:** an asymmetric read-out rather than a symmetric
confirm (v1's `review.md` B3), and the network as a secondary surface rather than the primary one.

## 15. Open questions for the owner

1. **Domain.** `beam.ashwinsathian.com` for a public tool, or something neutral?
2. **Abuse contact** for the about page.
3. **Analytics.** Proposed: none, so the privacy claim is absolute — accepting that discovery could be broken
   for real users without you knowing.
4. **No relay.** A minority of remote transfers between two mobile networks will fail. Acceptable as shipped,
   or is a small TURN budget worth revisiting? Spike 2 produces the number.
5. **The free-plan kill switch.** One anonymous tab can exhaust a shared daily quota and stop the service for
   everyone until 00:00 UTC, and that is not fixable on the free plan (§3.5). Accept the risk, or treat $5/month
   Workers Paid as the mitigation? This is the one place "zero recurring cost" has a real cost.
6. **Two calls I made that are really yours**, both reversible before MC: that a pair can be granted
   auto-accept and skip the receiving prompt (desktop Chromium only, scoped per §8), and that you are **not**
   listed by default, with a ten-minute window instead.
