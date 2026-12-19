# Security specification and threat model

Status: locked. Cryptography is in `crypto.md`; this document covers everything around it.

## 1. Assets and trust

| Asset | Where it lives | Must never |
|---|---|---|
| File contents and names | sender and receiver browsers | reach the server, Cloudflare (except as TURN ciphertext), logs |
| `K_link` | URL fragment, then worker memory | reach the server, history, logs, Referer |
| Session keys | crypto worker memory | leave the worker, be logged |
| TURN API token | `/usr/local/etc/beamapp/turn.token` (0600) | appear in config, plist, logs, client |
| Slot tokens | server memory, client memory | be logged |

Trusted: the two browsers and the JavaScript they run. Trusted for availability only: the Mac, Cloudflare,
Cloudflare TURN. Residual risk accepted and stated in the product: whoever serves the JavaScript (the Mac, and
Cloudflare because it terminates TLS) could ship malicious code. Mitigations are section 4, no third-party
scripts, and Cloudflare script-injection features turned off.

## 2. Threats and controls

| # | Threat | Control | Test that proves it |
|---|---|---|---|
| T1 | Server or network reads content | E2E AES-GCM; keys from ECDH + `K_link` | vectors; e2e asserts no plaintext name in WS traffic |
| T2 | Server swaps keys or SDP | key confirmation over `TH`; sealed SDP; DTLS fingerprint check | `handshake.test.ts` MITM case |
| T3 | Link leaks after the transfer | forward secrecy; slot burns on claim | e2e: reuse of a claimed link shows "already used" |
| T4 | Link scanners claim the slot | claim needs a click; fragment stripped on load; Allow prompt | e2e: opening the link without clicking never calls `/claim` |
| T5 | Nonce reuse | fresh keys per handshake; epoch + chunk index; never-reset seqs | property test seal spy |
| T6 | Truncation, reorder, duplicate, splice | AAD binds file, index, total, size, final flag; position cursor | property tests, negative vectors |
| T7 | Memory exhaustion by fast sender | 256-chunk window, ack after write | property test memory bound |
| T8 | Hostile names (`..`, RTL override, reserved, case collision) | `names.ts` sanitiser; `<bdi>` rendering; `filename*` | `names.test.ts`, e2e |
| T9 | Same-origin XSS through a downloaded file | fixed SW response headers incl. `sandbox` CSP; never the sender's MIME type | `sw` e2e checks headers |
| T10 | XSS in the app | strict CSP; no `{@html}`; no inline scripts or style attributes; Trusted Types report-only | e2e zero CSP violations |
| T11 | Sibling-subdomain attacks (other apps on `*.ashwinsathian.com`) | section 3 | `auth` origin-guard tests, httpapi `/ws` origin tests |
| T12 | Open-proxy abuse (sending is open to anyone, ADR-0013) | per-IP, per-IPv6-/48 (`slot.perNet48Max`) and global slot caps; per-IP create rate; no data relay on the Mac; signalling message rate and per-slot relay budget (`signalling.maxMsgsPerSec`, `signalling.maxBytesPerSlot`) | httpapi tests, slots `TestPerNet48Limit`, signal `limits_test.go` |
| T13 | TURN credential theft or runaway spend | minted only after ICE fails, per paired slot, ≤ 2 per peer, per-IP limits per minute and per day (`rate.turnPerDayPerIp`, also per IPv6 /48, so one network cannot trip the global cap), daily cap auto-kills, revoked on close, billing alert. Residual: a credential relays to any peer until revoked or expired, and many addresses together can still spend the daily cap (ADR-0013) | turn tests, httpapi `TestTurnPerDayPerIP` |
| T14 | Spoofed client IP | bind loopback; trust `CF-Connecting-IP` only from loopback; IPv6 keyed per /64, with a /48 aggregate for open slots and daily TURN mints | ratelimit tests |
| T16 | Denial of service on signalling | read limits, queues, deadlines, per-IP caps, global caps | signal tests |
| T17 | Malicious or buggy peer (protocol fuzzing) | strict validation order, limits before allocation, fatal errors close cleanly | fuzz tests on `decodeFrame`, `parseCtrl`, manifest |
| T19 | Plaintext left at rest by the OPFS staging sink (sinks.md 1b) | random `beam-` names, no file names in OPFS; removal on abort, error, cancel, run teardown, Discard, `pagehide`, 10 min after Close, and sweep at next start; per-file Web Locks so a sweep never touches another tab's file; feature off by default | `opfs*.test.ts`, `receiver.opfs*.test.ts`, `receiver.opfs.spec.ts` |
| T18 | Stale client after deploy | protocol version range, close 4001, SW never `skipWaiting` mid-transfer | signal tests, e2e |

## 3. Running on a subdomain (decided: ADR-0004)

BeamApp runs at `beam.ashwinsathian.com`, a sibling of other apps on the same registrable domain. Siblings are
*same-site*, so `SameSite` cookies do not stop cross-subdomain requests. Controls, all mandatory:

1. Every state-changing request requires `Origin` equal to the configured origin exactly, and rejects
   `Sec-Fetch-Site` values other than `same-origin` (`same-site` from a sibling is rejected).
2. `/ws` rejects any `Origin` other than the configured origin.
3. No `Access-Control-Allow-*` headers anywhere. No JSONP. No CORS.
4. `frame-ancestors 'none'`.
5. Download reputation: files are never hosted at stable URLs on the domain (service-worker stream ids are
   single-use and synthetic). Owner watches Google Search Console for the domain.
6. Migration trigger: any Safe Browsing warning, any abuse report, or any sibling compromise
   moves BeamApp to its own registrable domain. Only `config.origin` and the tunnel ingress change.

## 4. HTTP headers (exact)

Set by `server/internal/web` on HTML responses. `<origin-ws>` is `config.origin` with `https` replaced by
`wss` (`http` by `ws` in dev). In dev only, `connect-src` is `'self' ws://127.0.0.1:5173 ws://localhost:5173
<origin-ws>` (server.md 6).

```
Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; font-src 'self';
  img-src 'self' blob: data:; connect-src 'self' <origin-ws>; worker-src 'self'; manifest-src 'self';
  frame-ancestors 'none'; base-uri 'none'; form-action 'none'
Content-Security-Policy-Report-Only: require-trusted-types-for 'script'
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
Permissions-Policy: camera=(self), microphone=(), geolocation=(), payment=(), usb=()
Cross-Origin-Opener-Policy: same-origin
Cache-Control: no-cache, no-transform
```

(The CSP is one line on the wire; it is wrapped here for reading.)

Consequences for frontend code, enforced by review and the e2e CSP test:

- No inline `<script>`, no `on*=` attributes, no `javascript:` URLs.
- No static `style="..."` attributes in Svelte markup (Svelte clones templates via `innerHTML`, so a static
  style attribute is an inline style and is blocked). Use classes, or `style:prop={value}` directives, which
  Svelte applies through the CSSOM and CSP allows.
- No `{@html}`. No `eval`, no `new Function`. `'wasm-unsafe-eval'` allows WebAssembly compilation only (BLAKE3
  for read-back verification, sinks.md 6, owner decision D7); it does not allow `eval` or `new Function`.
- Trusted Types stay report-only until Svelte's template creation is confirmed compatible (task SEC-TT).

No page gets a third-party origin.

## 5. Secrets and logging

- Logs: `log/slog` JSON, allowed fields only (server.md 4). Client code never sends telemetry.
- The browser console in production logs no key material, names, paths, `d` payloads or tokens. A lint rule
  bans `console.*` in `src/` except `console.error` with a fixed message string.
- No analytics, no error reporting service, no third-party requests of any kind.

## 6. Abuse posture

- Sending is open to anyone (ADR-0013). There are no accounts to suspend; the controls are the limits in T12
  and T13. They stop one address or one IPv6 /48, not a botnet or proxy pool: many addresses together can fill
  `slot.globalMax` or spend `turn.dailyMintCap`. Both fail closed and recover by themselves (slots expire, the
  mint count resets at UTC midnight).
- Abuse reports go through the repository's GitHub security advisories and issues until the owner publishes an
  address (open question A5).
- Response: set `turn.enabled` to false and restart if relay spend is the problem; stop the daemon if the
  service itself is misused; move to a dedicated domain on the section 3 trigger; reply within 48 h.
- Not legal advice: E2E means the operator cannot inspect content. The mere-conduit position was not verified
  with counsel.
