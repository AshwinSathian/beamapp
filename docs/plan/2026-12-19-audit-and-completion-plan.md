# Beam: audit and completion plan (2026-12-19)

Status: decisions locked by the owner's instruction of 2026-12-19 ("adversarially review and lock in the
recommended choice"). Execution started the same day; section 8 is the live log. This file supersedes the
sequencing in `implementation-plan-v2.md` and `EXECUTION-PROMPT.md`. It does not supersede `CLAUDE.md`, whose
rules bind every task here.

Section 1 is where the repo stands. Section 2 is the audit. Section 3 is the locked decisions, each with the
strongest argument against it. Section 4 corrects the v2 design. Section 5 is the work, in order. Section 6 is
how an agent runs it. Section 7 is what the audit did not cover. Section 8 is the execution log.

Evidence labels, so nobody has to trust a summary:

- **[probe]** a throwaway test was run against the real modules and reproduced the defect.
- **[source]** the planning session read the cited lines and they say what is claimed.
- **[read]** an audit agent concluded it from reading code; not reproduced.
- **[measured]** a number from a run on the owner's Mac on 2026-12-19, with the caveats given.
- **[docs]** read from vendor documentation on 2026-12-19.

Every probe that backs a fix becomes a real failing-first test in the task that fixes it (`docs/testing.md`:
"every bug fix lands with a test that failed before the fix").

---

## 1. Where the repo stands

| Fact | Evidence |
|---|---|
| v1 (Go server on the Mac, Svelte SPA, pure TS engine) is implemented: 50 of 57 plan tasks done | `make gate` [measured] |
| `make verify` passes at `1e681e6`; `contract-baseline` = `1e681e6` | [measured]; initial JS 68.4 KB of 80 KB |
| One worktree, one branch, no stashes, **no git remote** | `git worktree list`, `git remote -v` |
| The v2 pivot (public app on Cloudflare Workers + Durable Objects, device pairing) stopped in pre-work. **No v2 product code exists**; 0 of 59 v2 tasks done | session record, 2026-11-22 |
| SPIKE-DO ran on real Cloudflare; its findings were recorded only in chat until this plan (now in `docs/m0-v2-results.md`) | session record |
| SPIKE-ICE was written and never run | `bench/ice-no-turn.md` |
| v1's M0 gates never ran; `docs/m0-results.md` and `docs/perf-log.md` do not exist. **Every speed and memory budget in `docs/product.md` is unmeasured on real devices** | file absence |
| Unfinished v1 tasks: `M0-SPIKE`, `SEC-TT`, `PERF-M1`, `OPS-DEPLOY`, `OPFS-SAFARI`, `M1-EXIT`, `M2-SPEC` | `implementation-plan.md` |
| `make e2e` could not run: pinned Playwright browsers (Chromium 1254, Firefox 1572, WebKit 2388) were not installed | [measured] |
| With the installed Chromium 1260 substituted: 274 passed, 0 failed, 4 `test.fixme` | [measured], off-pin, indicative |

SPIKE-DO findings (one network, one day, `workers.dev`):

- Objects hibernate after about 10 s idle. Auto-responded pings neither wake nor pin an object. A message every
  9 s or less keeps an object awake. Rosters rebuilt from socket attachments survive hibernation.
- **Sockets terminating at a Durable Object dropped with close 1006**: 0 per socket-hour at keepalive ≤ 12 s,
  about 4 at 13–15 s, 6–13 at 30 s, in every region tried. A plain Worker WebSocket on the same path never
  dropped. Cause unknown. The design's 45 s keepalive is not usable.
- A frozen client stayed in the roster for the full 180 s test.
- Billed GB-s per wake was not measured. The account is on **Workers Paid**; the design assumed the free plan.

Audit incident: the live-app agent ran two concurrent 2 GiB browser transfers alongside the WebKit e2e suite.
At 10:54 the Mac's WindowServer was killed by a watchdog and the session restarted; free disk had fallen to
6.4 GB. The agent's load is the likely trigger, not proven. It also emptied 40 `beamapp-e2e-*` / `beamapp-srv-*`
directories under `$TMPDIR` (1.3 GB the e2e fixture never removes). Section 6 rule 6 exists because of this.

---

## 2. Audit findings

Severity: **Blocker** breaks a stated goal or makes the next step impossible; **Major** is a real defect a user
or attacker will hit; **Minor** is worth fixing when the file is open.

### 2.1 Engine and crypto (`web/src/engine`, `web/src/workers`)

No interleaving was found that writes wrong bytes, skips or duplicates a chunk, or reuses a (key, nonce) inside
one engine instance. AAD coverage, truncation, reorder, replay and splice detection hold [read]. TS engine and
Go reference agree on key schedule, nonce, AAD and header layout [read].

| ID | Sev | Finding | Where | Evidence |
|---|---|---|---|---|
| E1 | Major (Blocker for v2) | Engine cannot be reused on one `KeySchedule` or run both directions: two `SenderEngine`s on one schedule reuse nonces and the only guard is DEV-only. Labels `data/s2r`, `ctrl/s2r`, `ctrl/r2s` and dirTag 1/2 are hard-coded by role. The v2 design calls these files "unchanged" | `engine/pipe.ts:70,87-90`; `sender.ts:89,118,206,370`; `receiver.ts:83,86,197,298`; `aead.ts:51` | [probe]; [source] |
| E2 | Major | Source-change detection never fires: `stat()` returns size and mtime of the same immutable `File` snapshot. Detection rests on the browser rejecting `read()`. No whole-file hash backs it up (`VERIFY_AFTER_SAVING = false`) | `workers/crypto.worker.ts:124-126`; `app/verify.ts:7` | [source] |
| E3 | Major | One awkward filename kills the whole transfer: `A:B test.txt` (macOS reports a Finder `/` as `:`) or a backslash makes the receiver throw `bad_path`, zero files delivered. A 300-byte UTF-8 name makes the sender constructor throw `bad_manifest` | `engine/names.ts:72-76`; `receiver.ts:273-277`; `sender.ts:112-113`; `ui/dropEntries.ts:103` | [probe]; [source] |
| E4 | Major | A crashed sender worker hangs the sender forever: the receiver wires `error`/`messageerror`, the sender does not | `flows/sender.browser.ts:31-37` | [source] |
| E5 | Minor | No production nonce guard; nonces strictly increase per key, so an O(1) check is valid; DEV set unbounded | `engine/aead.ts:44-51` | [source] |
| E6 | Minor | No aggregate manifest byte cap (~110 MB from a hostile sender, before consent); a repeated manifest re-runs a 100k-entry compare without limit | `engine/manifest.ts:73`; `receiver.ts:246-261` | [read] |
| E7 | Minor | `mtime` up to 2^53-1 validates; `Date` stops at 8.64e15; zip sink then aborts mid-archive | `engine/messages.ts:174`; `sinks/zip.ts:122` | [probe] |
| E8 | Minor | Sender backpressure undercounts: each `buffered` report zeroes bytes still queued worker→main; bounded only by the 16 MiB window | `workers/crypto.worker.ts:97-99` | [read] ×2 |
| E9 | Minor | `resume.epoch` ignored; file keys and `usedKeys` never wiped; in-channel control seq gaps accepted; Go reference hard-codes `chunkPlaintext` | `receiver.ts:222-229`; `aead.ts:200`; `tools/vectors/main.go:31` | [read] |

### 2.2 Networking and flows

| ID | Sev | Finding | Where | Evidence |
|---|---|---|---|---|
| N1 | Blocker | Any TURN-credential failure ends the transfer, including a direct connection about to complete and mid-transfer ICE `failed`. Matches the recorded 2.07 GB Safari failure at 58% ("connection lost, relay also failed") | `net/peer.ts:481-500` | [probe]; [source] |
| N2 | Blocker | 7.75 s offline permanently ends signalling (backoff 250…4000 ms then `ended`). The flow ignores the close because the channel reads open, so later restart and rebuild offers go nowhere. No `online`/`visibilitychange`/`pageshow` handler exists in net or flows | `net/signalling.ts:45,299-303`; `flows/sender.deps.ts:252-256` | [probe]; [source] |
| N3 | Major | Recovery dead-ends after a rebuild: `#build` resets `restartedAt`, so the next `failed` with relay already requested returns `none`. The receiver can never ask for a restart | `net/peer.ts:54-57,321` | [probe]; [source] |
| N4 | Major | Answers are not tied to the offer they answer; a stale answer is applied to a rebuilt connection | `net/peer.ts:277-281` | [probe] |
| N5 | Major | A data-channel failure with healthy ICE has no recovery: PeerLink reacts only to ICE state | `net/channelBridge.ts:116-123` | [read] |
| N6 | Major | A sender waiting for its receiver fails with `peer_left` 2 min after any signalling reconnect | `flows/sender.deps.ts:246-251,389-401` | [probe] |
| N7 | Major | 100k-file receive is quadratic on the main thread: 12.9 s of reducer time; 539 ms per `receiverRows()` at 50% | `flows/receiver.ts:286`; `flows/receiverRows.ts:38` | [probe] |
| N8 | Minor | No stall watchdog; user-cancelled download maps to `write_failed`; a second tab maps to `unexpected`; `connect_failed` copy says "Nothing was sent" mid-transfer | flows, `ui/errors.ts` | [read] |

### 2.3 Sinks and service worker

| ID | Sev | Finding | Where | Evidence |
|---|---|---|---|---|
| S1 | Major | Service-worker death mid-download stalls forever: credit timeout covers only the first credit; pongs never read | `sinks/swstream.ts:141-146,187-198` | [probe]; [source] |
| S2 | Minor | OPFS staging off; covers one ≥128 MiB file when on; by its own plan doc not proven to be the 58% cause (N1–N3, S1 are likelier) | `flows/receiver.browser.ts:41` | [source] |
| S3 | Minor | Sink capability frozen at claim time; `sinks.md` promises a reload that does not exist | `flows/receiver.deps.ts:229-231,486` | [read] |
| S4 | Minor | Zip >65,535 entries lacks a zip64 end record (client-zip 2.5.1); no `Content-Length` though it is predictable | `sinks/zip.ts` | [probe] |
| S5 | Minor | Blob sink peaks near 2× file size; zip and FSA retain every entry's stream or handle | `sinks/blob.ts:42,54`; `zip.ts:61,67,104` | [read] |
| S6 | Minor | Read-back verification never runs: needs WebAssembly, CSP lacks `'wasm-unsafe-eval'` (Q66) | `app/verify.ts` | [source] |

Sink per browser today: Chrome/Edge desktop `fsa-file`/`fsa-dir`; Firefox, Safari desktop, iOS Safari and
Chrome Android `sw-stream`/`sw-zip`. Chrome Android has had `showSaveFilePicker` since 132 [docs] and is forced
off by a `!mobile` check.

### 2.4 Go server and ops

No blockers. `go test -race` passed on signal, slots, auth, ratelimit; `go vet` clean.

| ID | Sev | Finding | Where | Evidence |
|---|---|---|---|---|
| G1 | Major | No message-rate, byte or lifetime cap after join: two link holders can tunnel data through the Mac for 4 h, against `security.md` T12 | `server/internal/signal/conn.go:502-539` | [probe] 58.6 MiB in 3.8 s |
| G2 | Major | Active slots never reaped before the 4 h cap; five dead tabs lock the owner out with `too_many_slots` | `server/internal/slots/slots.go:110-127` | [probe]; [source] |
| G3 | Major | Only `ReadHeaderTimeout` set; a dribbled POST holds a goroutine and fd | `server/cmd/beamapp/main.go:125-129` | [read] |
| G4 | Major | Log rotation loses logs after the first rotation (launchd holds the fd; newsyslog sends no signal) | `ops/newsyslog/beamapp.conf:4-6` | [read] |
| G5 | Minor | Worker scripts and `/sw.js` served without CSP; /48 holders bypass per-/64 limiters; TURN credentials (6 h) outlive slots (4 h); state memory-only; no compression; hub logs not JSON | `web/web.go:92-104`; `ratelimit.go:38-40`; `turn/turn.go:266-272` | [probe] / [read] |

Server behaviours the v2 design does not mention porting [read]: unwritten frames return to the pending queue
in order on socket replacement; 32-message queue for an absent peer; `proto` range check driving "Reload to
update" (close 4001); /48 aggregation; 15 s first-message deadline; pre-join socket caps; `joined` before queued
messages; byte-identical `d` forwarding; logs carry no IPs or tokens. `R1-SPEC-PROTOCOL` carries the table.

### 2.5 Gate and process

| ID | Sev | Finding | Where | Evidence |
|---|---|---|---|---|
| P1 | Major | Gate can go green on a regression: done-set read from the unprotected plan file (an untick hides failures and also makes `make e2e` exit 0); Vitest exit code discarded; later test files not in `contract-tests.txt`; `BEAMAPP_ALLOW_SPEC_EDIT=1` silently skips protection | `scripts/gate.py:54,71,120-141`; `Makefile:58-59` | [source] |
| P2 | Major | Gate can go red on healthy code: 7 of 20 runs failed before the harness fix; a 1000 ms real-time cutoff remains; 1 in 6 runs still failed under heavy load | `web/src/engine/testing/transfer.ts:72` | session record |
| P3 | Minor | Playwright outside the gate; e2e temp dirs never removed; CI actions pinned by tag; no `govulncheck`/`npm audit`; runbook's `make audit` missing | `Makefile`, `.github/workflows/ci.yml` | [read] |

### 2.6 UI, accessibility, product

Clean where measured: no axe violation at any impact except best-practice `region`; no horizontal scroll at 375
or 320 px or 400%; no text under 14 px; captured headings and leads match `copy.md`; focus lands on the new
heading at each state change. Not checked: keyboard walk, focus ring rendering, reduced motion by eye, real FSA
picker, real phones.

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| U1 | Major | Symbol names break mid-word at 375 px ("helicopte / r") on the Allow sheet and receiver waiting screen: the words read aloud for the security check | [measured] |
| U2 | Major | When the receiver declines, the sender is told "Finished files are saved on the receiving device"; same wrong copy when the receiver's write fails | [measured] |
| U3 | Minor | "Owner sign in" 98×19 px on phones; reused link says "expired"; server 404 is Go plain text; no font preload (`design-system.md` §4); `web/src/ui/copy.ts` missing though `copy.md` names it; "0.0 KB of 32 KB" | [measured] / [read] |
| U4 | Minor | One app chunk holds owner, sender, receiver, errors and emoji table; 11.6 KB of budget left for all of v2 | [measured] |
| U5 | Product | Five sender and three receiver actions per file plus a second live channel; no PWA manifest; a reload loses the transfer; no pause; no completion notification | [measured] / [read] |

### 2.7 Performance: the claim nobody has tested

| Measurement | Result | Caveat |
|---|---|---|
| Chromium→Chromium loopback, 256 MiB, three sinks | 26–27 MB/s (~210 Mbps) each | [measured] headless, off-pin build, WebKit suite running: lower bound |
| Engine alone in Node | 242 MiB/s | [measured] under load |
| Serial `openData` | 166 MiB/s | [measured] |

Same speed on every sink, so the limit is upstream of the sink; the engine alone is nine times faster. Per
64 KiB chunk the sender makes four copies and three async hops; the receiver makes two main-thread tasks and one
awaited `sinkWrite` round trip, strictly serial [read]. One published Chromium loopback test puts the raw data
channel near 45 MB/s regardless of chunk or buffer size (weak single source). Beam's hops versus the SCTP stack
call for different work and nothing in the repo distinguishes them. `docs/product.md` promises ≥ 300 Mbps on
Wi-Fi 6. P1 measures before P3 optimises.

### 2.8 v2 design: first contact is not sound as written

| ID | Sev | Finding | Design lines |
|---|---|---|---|
| C1 | Blocker | **The initiator pairs with no check.** Only the answerer scans or taps; the initiator screen is "Waiting". Whoever claims the code first (the server always can) completes both rounds and the initiator stores the pairing and its doorbell secret. Breaks "no absent human action can ever pair a device" | 86, 219-225, 665-669 |
| C2 | Blocker | **The SAS has no commitment.** Round 2 "may be sent concurrently", so a MITM holds both honest messages, then varies static key and handle per leg until the 40-bit SAS values collide: ~2^20 per leg, seconds, not "~2^40" | 475-478, 521-523 |
| C3 | Blocker | **The paired-device session handshake is one sentence** and no task implements it | 624-626 |
| C4 | Major | QR "transcript hash" has no defined length or source; if it carries the SAS, C2 breaks the scan path | 672 |
| C5 | Major | `rvId` is in the clear in the knock, so any doorbell attacher squats `pair:<rvId>` and denies every ring; the design claims the opposite | 536 vs 580-581 |
| C6 | Major | Doorbell attachment cap is the lock-out primitive the design rules out 40 lines earlier | 337-339 vs 589 |
| C7 | Major | Rotation contradictory (on Forget vs never on Forget) and under-defined; calendar rotation orphans pairs that do not meet inside each grace window | 291, 298-310, 651, 901 |
| C8 | Major | Knock MAC binds no direction; dedupe store has no pruning rule; a server winding back its stamp replays | 532-576 |
| C9 | Major | Auto-accept renewed by "any successful auto-accepted arrival": the peer it bounds keeps it alive forever | 879-880 |
| C10 | Minor | Stale text set to be copied verbatim into protected specs ("reveal in round 3", "`dk_self` rotates on Forget", "three pairing rounds", "Six things" over seven bullets) | 24, 381, 483, 647, 651, 655 |

Sixteen divergence points (A1–A16: round-1 contents, pair0 labels, round-2 encoding, one `modes` field for two
parties, tag input and order, `pairSecret` derivation, network-path `rvId`, timeouts) are pinned by
`R1-SPEC-CRYPTO`. What holds: unknown-key-share, misbinding, reflection, cross-rendezvous replay, forward secrecy
and KCI resistance of the four-DH session [read]. Rejecting a PAKE stays right: hash-to-curve on P-256 is not in
WebCrypto.

### 2.9 v2 plan and platform

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| V1 | Blocker | `tasks-v2.json` cannot be promoted: `tasks` is an object keyed by id with flat lists; gate scripts expect a list of `{id, tests:{go,web}}` | [source] |
| V2 | Blocker | `check-plan.py` fails on a missing test file, but the plan has implementers write the tests (v1 shipped stubs) | [read] |
| V3 | Blocker | After a big-bang MC nothing guards ~370 surviving v1 cases: their files become unowned | [read] |
| V4 | Blocker | M1's exit has no way to carry the file: SDP relay arrives in M3, no session task, no screen rewire | [read] |
| V5 | Blocker | MC is all owner tasks and agents may not start them, so nobody writes six specs, ~22 screen rows and the Go generator | [read] |
| V6 | Blocker | Presence staleness unworkable: `lastSeen` pushed only on real events | [read] + spike |
| V7 | Blocker | Doorbell name needs the epoch before the first connection, which delivers it | [read] |
| V8 | Major | Six tasks own only Playwright specs; the gate runs Vitest only | [read] |
| V9 | Major | `@cloudflare/vitest-pool-workers` is deprecated (now `@cloudflare/vitest-plugin`) and peers Vitest 4; repo is on 5.1.0 | [docs] |
| V10 | Major | "One free rate-limiting rule keyed on the doorbell path" is Enterprise-only; the Workers Rate Limiting binding (GA 2025-09) replaces it | [docs] |
| V11 | Major | Ordering errors: `PAIR-TRANSCRIPT` without `ENG2-AEAD`; `W-WS` ↔ DO cycle in tests; `sealDk` needed M1, arrives M3; first deploy is task 57 of 59 | [read] |
| V12 | Major | No prototype for ~22 new screens though rule 7 says "match the prototype" | [read] |
| V13 | Major | Execution prompt's first command `git tag -l` is denied to agents | [source] |

Platform facts that change the design [docs]:

| Fact | Value | Changes |
|---|---|---|
| Workers Paid DO | 1M requests and 400,000 GB-s/month included; $0.15/M requests; $12.50/M GB-s | No daily hard stop; failure mode is a bill |
| Incoming WS messages | billed 20:1 | "2.9% vs 31%" moot |
| Hibernation | idle objects eligible for hibernation are not billed for duration | optimistic reading is documented; still unmeasured |
| Spend limits | separate account-wide Workers and DO limits since 2026-11-13; open sockets keep billing | "no budget guard exists" is outdated |
| Cloudflare TURN | first 1,000 GB/month free, then $0.05/GB; API-minted credentials with TTL; 50–100 Mbps per allocation | "zero recurring cost means no TURN" no longer follows |
| Deploys | hibernated sockets remain connected on code adoption | contradicts design §3.8; unverified |
| Transferable `RTCDataChannel` | Chrome/Edge 130, Firefox 144, Safari 15 | design §3.15 outdated: whole data path can leave the main thread |
| P2P QUIC / WebTransport | nothing ships; W3C repo archived 2026-06 | `RTCDataChannel` stays the transport |

Monthly cost at 10 s keepalive on Paid (an agent's arithmetic from the design's usage model, pings assumed
billable): ~$5 at 200 daily users, $5–18 at 2,000, $8–183 at 20,000. One unbounded hostile tab: ~$35/day.

---

## 3. Locked decisions

Each row: the decision, the strongest argument against it, and why it stands (or what changed).

| # | Locked | Strongest objection | Why it stands |
|---|---|---|---|
| D1 | **v1 is the shipping product now; v2 continues re-sequenced** (additive contract, deploy early, delete v1 last) | "v2 is what the owner asked for; fixing v1 is wasted work" | v2 is months from a usable slice and has three crypto blockers in its design. Every P2 fix lands in modules v2 keeps (`engine`, `workers`, `sinks`, `sw`, `net/peer.ts`), or carries over as a requirement on the rewrite. Nothing is wasted |
| D2 | **Fix G1 and G2 in the Go server**; leave G3–G5 | "The server is deleted in v2" | v1 is the product until R2. G1 is an open relay through the owner's home uplink; G2 is an owner lock-out. Both are small. G3–G5 die with the server |
| D3 | **Keep a capped TURN relay in v2** | "Zero recurring cost was a stated goal" | 1,000 GB/month is free. Published data says roughly one session in five needs a relay, more on cellular. Removing it deletes working code so the product fails more often. Caps: Worker-minted, short TTL, daily mint cap, kill switch, "Relayed" tag kept |
| D4 | **Commit-reveal SAS and two-way completion** (section 4.1) | "More round trips; the design had nine reviews" | Without it C1 and C2 stand: a free MITM. It uses only SHA-256 and HMAC, so "no new primitives" holds. One extra message is cheap |
| D5 | **Picker path: initiator taps two return symbols shown by the answerer** | "Two extra taps; a yes/no is simpler" | Yes/no is the confirm button the design rejected for failing open. Return symbols fail closed: with no honest second device there is nothing to read |
| D6 | **Keep a one-off transfer that stores no pairing** | "Two paths to maintain" | Sending to a friend once is v1's core use. v2 would otherwise make every recipient a permanent paired device. It is the same ceremony with storage skipped |
| D7 | **Allow `'wasm-unsafe-eval'`** so verification runs (Q66) | "Widens the CSP" | It permits WebAssembly compilation only, not `eval`; WASM has no DOM access. The alternative, a hand-written TS BLAKE3, also needs a protected spec change (`sinks.md` 6 names `hash-wasm`) and is slower. Owner applies the drafted diff because `security.md` and `web_test.go` (`TestCSPExact`) are protected |
| D8 | **First public v2 release**: code pairing (picker and scan), transfer with relay, paired list with reach-anywhere. Later: network discovery, auto-accept, drag-anywhere | "Discovery is the AirDrop feature" | Discovery needs the room object, an IP source and the staleness fix, and is never a trust signal. It does not block a usable product |
| D9 | **Abuse gate without Turnstile**: Rate Limiting binding, in-object caps, both spend limits, kill switch, all in the first deploy | "A determined script bypasses the origin guard" | True, and the spend limits cap the damage. Turnstile adds a third-party script to a strict CSP and a privacy caveat; add it only if abuse appears |
| D10 | Domain stays `beam.ashwinsathian.com`; **no analytics**; abuse contact is a dedicated alias the owner creates before the public deploy (blocks `LEGAL`, nothing else) | "A personal domain for a public tool" | It is the domain the tunnel and certificates already serve; moving is cheap later. The abuse contact cannot be chosen for the owner |
| D11 | **SPIKE-DO findings recorded** in `docs/m0-v2-results.md`; re-run on the production hostname from a second network (`M-DO`) | "One spike is enough" | One network, one day, `workers.dev`: the keepalive is the highest-leverage constant in v2 |
| D12 | Design §15 q6: **auto-accept stays, deferred to P7; unlisted by default** | "Auto-accept is a remote write primitive" | Desktop Chromium only, scoped, with C9's fix. Deferred, so it costs nothing now |
| D13 | **No git remote exists, so "push" cannot run.** Agents do not create a hosting repository on the owner's behalf | "Full autonomy was granted" | Creating a public or private repo publishes the source under a name and visibility only the owner should choose. Commits land on local `main`; the owner adds a remote and pushes |

---

## 4. Corrections to the v2 design

Go into the rewritten specs (`R1-SPEC-*`); the crypto ones also get a `security-reviewer` pass and an ADR.

### 4.1 First contact (fixes C1, C2, C4)

Round 1 unchanged: both send `pk_e` in the clear, order `Lo`/`Hi`, abort on equality, derive `TH0` and `pair0`.

Round 2 becomes three **sequential** messages under `pair0`, fixed binary encoding (no JSON slack to grind):

1. `Lo` sends `c = SHA-256(nLo || payloadLo)`; `nLo` is 32 random bytes;
   `payload = pk_i || u8(len(handle)) || handle || u8(deviceClass) || u16be(modes)`.
2. `Hi` sends `payloadHi || nHi`.
3. `Lo` sends `payloadLo || nLo`; `Hi` recomputes `c`, `ctEqual`, aborts on mismatch.

`TH_pair` binds `TH0`, both payloads and both nonces in `Lo`/`Hi` order. `Lo` is bound before it sees `nHi`;
`Hi` picks `nHi` before it sees `payloadLo`; nobody can steer the SAS: 2^-40 per ceremony whatever the compute.
Every message has a timeout from `spec/params.json`; a resend must be byte-identical.

Completion, so the initiator is authenticated too:

- **Scan path.** QR is `beam2:<rvId>:<check>:<qrKey>`: `check` = 32-byte `HMAC(key("qr"), TH_pair)`, `qrKey` =
  16 fresh bytes. The answerer returns `HMAC(qrKey, TH_pair)`; the initiator stores nothing until it verifies.
  Residual stated in `security.md`: photographing the screen during the ceremony **and** controlling the network.
- **Picker path** (D5). After the answerer's five taps verify, it shows two return symbols from
  `key("sas/back")`; the initiator taps them from eight candidates each; compared once; fails whole.
- `dk_self` and `pairSecret` stored only after both directions complete. An abort after the human check burns
  the rendezvous on both sides.

### 4.2 Session handshake (fixes C3)

Proposed for `crypto.md` with vectors: fresh `pk_e` both sides; `L`/`H` by stored `pk_i`;
`TH_s = SHA-256("beam/v2/session" || rvId || pk_eL || pk_iL || pk_eH || pk_iH)`; four-DH `IKM` in `L`/`H` order;
`PRK = sign(pairSecretKey, IKM)`; labels expanded with `TH_s`; both confirmation tags verified before any SDP is
sealed. `pairSecret` not ratcheted, stated as a decision.

### 4.3 Roles and nonces (fixes E1)

Normative: **one `KeySchedule`, one transfer, one engine pair.** The other direction runs a new session
handshake. Engines take `{ctrlOut, ctrlIn, data, dirTag}` derived from side and direction; the
one-engine-per-schedule-per-role rule is enforced in the schedule object; the production nonce guard backs it.

### 4.4 Doorbell and knock (fixes C5–C8)

- `rvId` removed from the knock; both sides derive it from `nonce16` and `pairSecret`.
- No attachment cap on `dev:`; non-knock-length frames dropped.
- Knock MAC covers a direction byte and the receiver's `devId_t`; replay protection is a persisted per-pair
  high-water timestamp.
- `dk_self` rotates only on a pending Forget or "Rotate now". No calendar rotation.

### 4.5 Platform (fixes V6, V7, V10 and the spike findings)

- `signalling.keepaliveMs = 10000`, pending `M-DO`.
- A dropped signalling socket is routine: jittered retry while the page is open, immediately on `online`,
  `visibilitychange`, `pageshow` (N2's fix, written into the spec).
- Staleness decided by the object: on every wake it closes members whose auto-response timestamp is older than
  three keepalives; the ring handler checks before answering.
- `GET /time` returns `{epoch, serverTimeMs}` before any socket opens.
- Abuse controls before any object is addressed: Rate Limiting binding on the /64 and the doorbell name;
  in-object bucket, message total and lifetime cap; DO and Workers spend limits with alerts; kill switch.
- The two "capacity" screens become the two spend-limit pauses.
- TURN kept (D3); a failed mint means "no relay", never a failed transfer (N1).
- Auto-accept renewed only by a local user act (C9); per-file and per-day caps get params keys.
- C10's stale sentences corrected before anything is copied into a spec.

---

## 5. The work

Each phase ends with `make verify` green and v1 working, until R2. Tasks get a block in
`implementation-plan.md` and an entry in `tasks.json` in the v1 format, so the existing gate tracks them. New
tests go in new files. A task that needs a protected file changed drafts the diff into `docs/plan/drafts/` and
stops for the owner.

### P0: record the truth (agents; owner applies protected parts)

| Task | What | Done when |
|---|---|---|
| `R0-RESULTS` | SPIKE-DO conclusions in `docs/m0-v2-results.md`; spike code committed; `.wrangler/` ignored | no "not measured" where a result exists |
| `R0-BROWSERS` | Install the pinned Playwright browsers | `make e2e` runs Chromium and Firefox |
| `R0-GATE` (owner applies) | Drafted diff: done-task baseline so an untick is detected; fail on non-zero Vitest exit; pin baseline SHA in CI; add later test files to `contract-tests.txt`; one-retry flake report (P2); e2e fixture removes temp dirs | an unticked done task and an unhandled rejection each turn the gate red |
| `R0-AGENTS` (owner applies) | Drafted diff: agent and command files for v2 paths; pre-flight uses `git rev-parse contract-baseline` | agent files name paths that exist |

### P1: measure (owner for devices)

| Task | What | Decides |
|---|---|---|
| `M-PIPE` | Bench page: 1 GiB over a real `RTCDataChannel`, four configurations (raw channel; plus crypto; full Beam; full Beam with the channel transferred to the worker), Chrome/Firefox/Safari; results in `docs/perf-log.md` | which P3 tasks are worth doing |
| `M-LAN` (owner) | `docs/testing.md` §4 gates on two real devices against `iperf3`; 4 GiB + 1 B and 0 B; heap with a throttled sink | whether 300 Mbps and 150 MB budgets hold |
| `M-ICE` (owner) | SPIKE-ICE: 20 carrier↔carrier and 20 carrier↔home attempts | confirms D3 with a number |
| `M-DO` (owner) | Keepalive matrix (10/12/15/30 s) for an hour on the production hostname from a second network, hidden-tab variant, live redeploy with sockets attached | `keepaliveMs`; deploy behaviour |
| `M-SAFARI` (owner) | `OPFS-SAFARI` (`docs/testing.md` §6) and a 2 GiB SW download on a real iPhone | whether OPFS can turn on; iOS size limit |

### P2: fix what v1 ships and v2 keeps (agents, test-first)

| Task | Fixes | Files | Test proves | Spec risk |
|---|---|---|---|---|
| `FIX-PEER-RECOVERY` | N1, N3, N4 | `net/peer.ts` | rejected `fetchTurn` with ICE checking or mid-transfer continues on STUN; a third `failed` after relay and rebuild rebuilds again with backoff until the loss window; a stale answer for an older offer generation is dropped | `engine.md` 7, `frontend.md` 138-144 |
| `FIX-SIG-RECOVERY` | N2, N6 | `flows/sender.deps.ts`, `flows/receiver.deps.ts` (the protected client schedule stays) | after the client gives up with the channel open, the flow re-opens signalling on `online`/visible and when PeerLink must signal; loss timer armed only after a peer was present | `frontend.md`; protected `signalling.test.ts` pins the client schedule |
| `FIX-WORKER-DEAD` | E4 | `flows/sender.browser.ts` | worker `error` rejects pending calls and surfaces an error | none |
| `FIX-SW-WATCHDOG` | S1 | `sinks/swstream.ts`, `sw/streams.ts` | a worker that lost its registry makes `write()` reject `write_failed` within one keepalive | `sinks.md` |
| `FIX-ROWS` | N7 | `flows/receiver.ts`, `receiverRows.ts`, `senderRows.ts` | 100k `fileDone` events in linear time | none |
| `FIX-NONCE-GUARD` | E5 | `engine/aead.ts` | non-increasing nonce under one key throws in a production build; memory O(keys) | `crypto.md` additive |
| `FIX-BACKPRESSURE` | E8 | `workers/crypto.worker.ts`, `net/channelBridge.ts` | queued bytes never exceed pause threshold plus one frame | none |
| `FIX-NAMES-SEND` | E3 (sender half) | pick-time validator reusing `splitAndSanitize` and manifest limits | a selection with one unsendable name sends the rest and flags that file | the receiver half (`bad_path` per file) needs `sinks.md` 5 rule 5: owner |
| `FIX-MTIME` | E7 | `engine/messages.ts` | `mtime` beyond the `Date` range is dropped, not fatal | `protocol.md` |
| `FIX-SRV` | G1, G2 | `server/internal/signal`, `slots` | flooding connection closed 1008; slot with both sides gone past the resume window reaped | `server.md`, params: owner |
| `FIX-COPY` (owner applies `copy.md`) | U1, U2 | `ui/CodeEmoji.svelte`, `ui/errors.ts` | names never break mid-word at 320 px; a decline tells the sender "declined" | `copy.md` |
| `FIX-VERIFY` (owner applies CSP) | S6, E2 | CSP constant, `app/verify.ts` | verification runs with no CSP violation | `security.md`, `web_test.go` |
| `FIX-STAT` | E2 | `workers/crypto.worker.ts` | with a `FileSystemFileHandle`, `stat()` re-reads it; e2e mutates a file mid-send per browser | none |

### P3: performance (scope set by `M-PIPE`)

| Task | What | Run if |
|---|---|---|
| `PERF-READAHEAD` | sender reads 1–4 MiB per blob read, cut into chunk views | always |
| `PERF-SMALL` | one call to open, write and close a single-chunk file; skip the duplicate stat | always |
| `PERF-SPLIT` | split the app chunk by route; preload Figtree latin | always |
| `PERF-COALESCE` | receiver decrypts ahead, writes in order, coalesces 1–4 MiB per sink call (`engine.md` 4 reworded) | pipeline is the limit |
| `PERF-DC-WORKER` | transfer the `RTCDataChannel` into the crypto worker; drop per-frame `buffered`; OPFS sink with a sync handle in that worker | `M-PIPE` config 4 beats 3 |
| `PERF-FRAME` | negotiate frame size from both `sctp.maxMessageSize` values; window in bytes | folded into R1, only if per-message cost matters |

Not planned (no evidence): parallel channels on one connection (one SCTP association), multi-worker encryption,
WASM crypto, on-the-fly compression (no zstd in browsers; ciphertext length leaks content).

### P4: v2 contract, additive (R1; agents draft, owner applies)

Agents draft every protected file into `docs/plan/drafts/r1/`; the owner reviews, applies, runs `make vectors`,
commits, moves the tag. v2 functions sit beside v1's, so v1 stays green.

| Task | Deliverable |
|---|---|
| `R1-DEPS` (owner) | `wrangler`, `@cloudflare/workers-types`, `@cloudflare/vitest-plugin`, exact versions |
| `R1-SPEC-CRYPTO` | `crypto.md` for `beam/v2` with 4.1–4.4 written out and A1–A16 pinned; ADR; `security-reviewer` pass first |
| `R1-SPEC-PROTOCOL` | name spaces, envelopes, close codes, the full "ported from server.md" table (2.4) |
| `R1-SPEC-WORKER` | `worker.md`: 4.5, Paid cost table, spend limits, kill switch, TURN mint, `/time` |
| `R1-SPEC-REST` | `engine.md` (4.3), `frontend.md`, `security.md` (threat table corrected per C10), `testing.md`, `parameters.md` |
| `R1-PARAMS` | new params blocks added; v1 blocks kept until R2 |
| `R1-VECTORS` (owner runs `make vectors`) | pair0, pair with commit-reveal, session, knock; all three equality aborts |
| `R1-COPY-SCREENS` | `copy.md` keys, `screens.md` rows **and prototype screens** for the D8 scope |
| `R1-TESTS` | contract stubs ("not implemented") for every P5/P6 task, listed in `tasks.json` |
| `R1-HARNESS` | Worker tests as a separate serial Vitest run under `web/worker/`; ESLint bans for the DO tree |

### P5: first public slice

Exit: two real devices pair by code, check by picker or scan, move a 64 MiB file byte-identically, with relay
when no direct path exists, on a deployed preview hostname.

1. `W-SHELL` (routing, assets, generated `_headers` incl. CSP on worker scripts, `/time`, RL binding, spend
   limits, kill switch; **deployed to preview here**). 2. `W-HARNESS`. 3. `DO-RV` (`code:` and `pair:`, bucket,
   zero rows, staleness). 4. `ENG2-KDF`, `ENG2-HANDSHAKE`, `ENG2-SESSION`, `ENG2-AEAD`, `ENG2-ROLES`.
5. `ID-KEYS`, `ID-STORE` (versioned migrations, never wipe), `ID-HANDLE`. 6. `NET2-SIGNAL` (N2, N4, N6 rules).
7. `NET2-PEER`, `W-TURN`. 8. `PAIR-TRANSCRIPT`, `PAIR-CANDIDATES`, `PAIR-MACHINE`, `PAIR-QR`, `PAIR-SCAN`.
9. `FLOW2-SEND`, `FLOW2-RECV` (stall watchdog, error mapping). 10. `UI-HOME`, `UI-CEREMONY-SHOW`,
`UI-CEREMONY-PICK`, `UI-CEREMONY-SCAN`, `UI-TRANSFER-REWIRE`. 11. `E2E2-SLICE` (manual in the gate).

### P6: reach anywhere, then the rest

`DO-DEV`, `KNOCK`, `DK-EXCHANGE`, `UI-PAIRED`; `UI-SETTINGS-*` (split); `TRUST-HYGIENE`; `A11Y-V2`; `LEGAL`
(owner); `OPS-DEPLOY2` (owner); `R2-DELETE` (owner: delete `server/`, `ops/`, v1 flows, old vectors and params;
surviving v1 tasks stay as done so their tests stay guarded); `RELEASE-GATE` (owner, real iPhone and Android).

### P7: beyond the basics (after the public slice; each gets a short spec first)

| Capability | Limit to state honestly |
|---|---|
| Same-network discovery (`DO-ROOM`, window, network screen) | grouped by public IP; never a trust signal |
| Per-file OPFS staging on Safari/Firefox; `showSaveFilePicker` on Chrome Android | depends on `M-SAFARI` |
| Resume after reload or crash (partial file and position in OPFS, sender re-picks, whole-file hash confirms) | sender re-selects outside Chromium; Safari evicts after 7 days unused |
| PWA manifest, Web Share Target, File Handling, completion notification | Share Target Android-only |
| Pause and resume | |
| Auto-accept, scoped, with C9's fix | desktop Chromium only |
| Zip64 end record above 65,535 entries; `Content-Length` on zip | needs a client-zip change or replacement: owner approval |

Do not promise: transfer on a locked iPhone or long-backgrounded Android tab; silently waking a paired device;
saving to a chosen folder on Firefox or Safari; link speed on high-latency paths; every connection direct.

---

## 6. How an agent runs this

`EXECUTION-PROMPT.md` stays the model (orchestrator dispatches one implementer, then reviewers in parallel, then
verifies the claim itself). Changes:

1. Pre-flight: `git rev-parse contract-baseline` and `make gate`. Not green: stop.
2. One implementer at a time; reviewers in parallel.
3. Test first, converted from the probe; a fix with no failing-first test is not done.
4. Stop on any spec conflict: report task, file and line, two readings, a recommendation; move to the next
   independent task.
5. Never touch a protected path: draft into `docs/plan/drafts/` and hand the diff to the owner.
6. Machine safety: one browser job at a time, never `make e2e` beside another Playwright run or a manual
   transfer; no test file over 256 MiB without checking free disk; stop every process you start, by pid; remove
   temp directories you create.
7. Report what ran: command and summary line, each reviewer's verdict, what was not verified.
8. One line per task in section 8 of this file.

| After | Must be true |
|---|---|
| P0 | an unticked done task turns the gate red; `make e2e` runs both browsers |
| P1 | `docs/perf-log.md` has the `M-PIPE` rows and device results; D3 and keepalive confirmed from numbers |
| P2 | every Blocker/Major in 2.1–2.3 has a test that failed before and passes now, or a recorded reason it moved to the v2 rewrite or the owner |
| P4 | `make verify` green with v1 intact and v2 stubs pending; vectors cross-checked |
| P5 | the P5 exit sentence, on a deployed hostname, on two physical devices |
| P6 | v1 deleted, gate green, release checklist walked |

---

## 7. What the audit did not cover

- No real phone, Safari, Firefox run or real FSA picker; browser claims about them come from docs or code.
- Throughput measured once, headless, loopback, off-pin Chromium, under load.
- 2 GiB transfers, small-file runs, scripted robustness probes and the keyboard walk did not run (browser
  session lost mid-audit).
- Production CSP and live-site headers not observed.
- Cloudflare facts read from docs; nothing deployed. Unknown: whether auto-responded pings bill as requests, GB-s
  per wake, the 1006 cause, whether deploys drop hibernated sockets.
- Section 4's crypto has had one agent review plus the planning session; no outside review, no vectors.
- `docs/open-questions.md` (~177 KB) was searched, not read end to end.

---

## 8. Execution log

One line per task: id, commit, verification, reviewer verdicts, anything open.

| Task | Commit | Verified | Notes |
|---|---|---|---|
| FIX-PEER-RECOVERY | this commit | `make verify` exit 0; 7 new tests | security-reviewer: approve. Open (low): receiver whose own TURN fetch fails before ICE ever connected reports at once instead of waiting for the sender's relay restart |
| FIX-WORKER-DEAD | this commit | `make verify` exit 0; 3 new tests | self-reviewed; small change in shared `RpcPeer` |
| FIX-ROWS | this commit | `make verify` exit 0; new test fails at 4.5 s without fix | open: reducer `fileDone` still copies and scans `doneFiles` (O(n) per event; ~13 s spread over a 100k-file transfer) because the protected reducer tests pin `doneFiles` as an array |
| FIX-NONCE-GUARD | this commit | `make verify` exit 0; new test fails without fix | security-reviewer: approve; its memory finding (unpruned sets in production) applied: production uses the O(1) increasing check for every key, DEV keeps the exact set. crypto.md 10 still says debug-only: owner to note the stronger guard |
| FIX-SIG-RECOVERY | this commit | `make verify` exit 0; N6 test fails without fix | spec-reviewer: changes needed, then applied: 4009 role_taken retried across the server ping+pong window, keepAlive = channel ever opened, slot_not_found ends as session_lost. Known gap: sends queued in a client that gives up are dropped (no replay, seq guard); recovery comes from the next restart/rebuild offer. Revival is a full join, not a resume-token rejoin (architecture.md 4 wording): owner note |
| FIX-MTIME | this commit | `make verify` exit 0; new test fails without fix | self-reviewed |
| e2e run | after FIX-SIG-RECOVERY | `make e2e` (pinned Chromium + Firefox): 545 passed, 10 skipped, 1 failed: Firefox server-restart, ICE failed under full-suite load with relay disabled (503), so the receiver ended before the restart; passed 2 of 2 alone. Same outcome before these fixes, earlier. Open (minor): the sender shows "This page hit a problem" for a receiver-side relay failure |
| FIX-BACKPRESSURE | 8467e78, 7c283c0 | `make verify` exit 0; new test fails without fix (8.8 MB queued vs 4.4 MB bound) | security-reviewer: approve; its minor finding (report `relayed` after `buffered`, and after the bridge ended) applied |
| FIX-NAMES-SEND | b9d4246, fbe9f5b | `make verify` exit 0; property test over 2000 random paths | security-reviewer: approve with a major finding, applied: picks whose sanitised or folded name clashes with a parent folder, and empty folders over MAX_PATH_UNITS, are left out as failed rows (`refusedPaths`). Copy for those rows: owner-changes 6 |
| FIX-STAT | 5605bf2, 655555d | `make verify` exit 0; e2e `source-change.spec.ts` passes on Chromium and Firefox and fails on Firefox without the fix (a mix was handed over as "Sent") | security-reviewer: blocker found (recheck cached across a resume), fixed with a test. Probe: Chromium and WebKit refuse a read after a change; Firefox reads new bytes. Cost on Firefox: a second full read of each multi-chunk file before its last chunk |
| PERF-READAHEAD | not committed | built, 2 runs each way: 31–33 MB/s with and without | removed: no end-to-end gain, see `docs/perf-log.md` |
| PERF-SPLIT | not committed | build measured: receiver 68 KB vs 73 KB gzipped | dropped: one more round trip on load outweighs 5 KB |
| M-PIPE (loopback) | this commit | `docs/perf-log.md` | SCTP is the ceiling (Chromium 42, Firefox 25 MB/s raw); PERF-FRAME not worth it; PERF-COALESCE / PERF-DC-WORKER wait for device runs |
| not done | | S1, G1, G2, U1, U2, E3 receiver half, D7: protected files, see `docs/plan/drafts/owner-changes.md` (U1 is in the prototype itself, item 10). Device performance runs (phones, a real network) need hardware |
