# Server specification

Status: locked. One Go binary (`beamapp`) on the owner's Mac, behind `cloudflared`. It never sees file bytes,
file names, keys or plaintext SDP. It serves the static app, authenticates the owner, forwards opaque signalling
messages between the two peers of a slot, and mints Cloudflare TURN credentials on demand.

Go module: `beamapp` at the repository root (`go.mod`). Go 1.27. Dependencies, exhaustive:
`github.com/coder/websocket`, `golang.org/x/crypto` (argon2 only), `golang.org/x/time` (rate only).
Everything else is the standard library. Values come from `spec/params.json` through package `beamapp/spec`.

## 1. Package layout and contracts

```
spec/                       package spec: //go:embed params.json; var P Params (typed struct, loaded in init, panics on parse error)
server/cmd/beamapp/         main: subcommands serve, passwd, version
server/internal/clock/      type Clock interface { Now() time.Time }; Real; Fake (Advance)
server/internal/config/     Load(path string) (Config, error)
server/internal/slots/      slot store and state machine (pure, injected clock and randomness)
server/internal/ratelimit/  token buckets keyed by client IP; ClientIP(r)
server/internal/auth/       passphrase hashing, sessions, invites, request guards
server/internal/turn/       Cloudflare TURN client, caps, kill switch, revocation
server/internal/signal/     WebSocket hub: join, rejoin, forward, queue, ping
server/internal/httpapi/    HTTP routes and handlers (JSON)
server/internal/web/        embedded static files (dist/), security headers, cache rules
server/internal/metrics/    expvar counters, served only on the metrics listener
```

### `slots`

```go
type State string
const (Created State = "created"; Waiting State = "waiting"; Paired State = "paired"; Active State = "active"; Closed State = "closed")
type Role string
const (Sender Role = "s"; Receiver Role = "r")

type ID [16]byte
type Token [16]byte

type Slot struct {             // snapshot; the store owns the real one
    ID        ID
    State     State
    CreatedAt time.Time
    ClaimedAt time.Time        // zero until claimed
    Guest     bool             // created through an invite
    InviteID  string
}

var (ErrNotFound, ErrExpired, ErrAlreadyClaimed, ErrBadToken, ErrBadState, ErrLimit, ErrIPLimit error) // sentinel errors

type Store struct{ /* mutex per slot + map */ }
func New(c clock.Clock, rnd io.Reader) *Store
func (s *Store) Create(ip string, guest bool, inviteID string) (Slot, Token, error)   // sender token; ErrLimit at slot.globalMax, ErrIPLimit at slot.perIpMax
func (s *Store) Claim(id ID) (Token, error)                                           // receiver token; compare-and-swap; ErrAlreadyClaimed
func (s *Store) Authenticate(id ID, role Role, tok Token) (Slot, error)               // constant-time token compare; ErrBadToken
func (s *Store) SenderJoined(id ID) error                                             // created -> waiting
func (s *Store) MarkActive(id ID) error                                               // paired -> active (needs both peers' "active")
func (s *Store) Touch(id ID)                                                          // resets paired-idle timer on any signalling traffic
func (s *Store) Unattended(id ID, yes bool)                                           // hub: no socket on either side (active timer); fires no hook
func (s *Store) Close(id ID, reason string)
func (s *Store) Get(id ID) (Slot, error)
func (s *Store) Sweep() []ID                                                          // closes expired slots, returns them; called by the janitor
func (s *Store) OnClose(fn func(id ID, reason string))                               // hook for turn revocation and hub cleanup
```

Transitions (anything else returns an error and changes nothing):

| From | Event | To | Timer |
|---|---|---|---|
| none | `Create` | created | `slot.createdTtlMs` |
| created | sender `join` | waiting | `slot.waitingTtlMs` from creation |
| created or waiting | `Claim` | paired | `slot.pairedIdleMs`, reset by `Touch` |
| paired | both peers sent `active` | active | none while a signalling socket is attached; `slot.unattendedActiveMs` once neither peer has one (`Unattended`) |
| any open state | `slot.hardCapMs` since creation, TTL expiry, both `bye`, `Close` | closed | none |

A closed slot is kept as a tombstone for 10 minutes so late requests get `ErrExpired` (410) rather than
`ErrNotFound` (404), then removed. The hard cap closes only the signalling slot; a transfer already running
peer to peer is unaffected.

### `ratelimit`

```go
func ClientIP(r *http.Request) string
    // If r.RemoteAddr is loopback and CF-Connecting-IP is a valid IP, use it; otherwise r.RemoteAddr's host.
    // IPv6 addresses are reduced to their /64 prefix string, e.g. "2001:db8:1:2::/64".
type Limiter struct{ /* map[key]*rate.Limiter with LRU eviction at 10,000 keys */ }
func NewPerMinute(n int) *Limiter
func NewPerHour(n int) *Limiter
func (l *Limiter) Allow(key string) bool
```

### `auth`

```go
func HashPassphrase(pass string) (string, error)       // argon2id PHC string with params from auth.*
func VerifyPassphrase(phc, pass string) (bool, error)  // constant time
type Sessions struct{}                                  // in-memory, 128-bit random ids, sessionTtlMs
func (s *Sessions) Create() (id string, expires time.Time)
func (s *Sessions) Valid(id string) bool
func (s *Sessions) Revoke(id string)
type Invites struct{}                                   // in-memory, token stored as SHA-256
func (i *Invites) Create(label string) (inv Invite, token string)
func (i *Invites) Redeem(token string) (Invite, error) // single use; ErrInviteUsed, ErrInviteExpired, ErrInviteUnknown
func (i *Invites) Revoke(id string) error
func (i *Invites) List() []Invite
func SameOriginGuard(allowed ...string) func(http.Handler) http.Handler
    // For non-GET/HEAD/OPTIONS: require Origin to equal one of allowed AND Sec-Fetch-Site == "same-origin"
    // (when present). Else 403 {"error":"bad_origin"}. Production passes exactly config.origin (section 6).
type LoginThrottle struct{}                             // rate.loginFailuresPer15MinPerIp per IP, then 429;
                                                        // above rate.loginGlobalPerHourBeforeDelay globally, delay each attempt by loginGlobalDelayMs (never refuse)
```

Cookie: `__Host-s=<b64u 16 B>; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=43200`. In dev mode
(`config.Dev`, localhost only) the `Secure` attribute and `__Host-` prefix are dropped and the name is `s`.

### `turn`

```go
type ICEServer struct { URLs []string `json:"urls"`; Username string `json:"username,omitempty"`; Credential string `json:"credential,omitempty"` }
type Minter interface { Mint(ctx context.Context, ttl time.Duration) ([]ICEServer, string /*username*/, error); Revoke(ctx context.Context, username string) error }
func NewCloudflare(keyID, apiToken string, hc *http.Client) Minter
    // POST https://rtc.live.cloudflare.com/v1/turn/keys/{keyID}/credentials/generate-ice-servers
    //   Authorization: Bearer {apiToken}; body {"ttl": <seconds>}; expects 201 {"iceServers":[...]}
    // POST .../credentials/{username}/revoke -> 204
    // Drops every URL whose port is 53. Timeout 5 s.
type Service struct{}
func NewService(m Minter, c clock.Clock) *Service
func (s *Service) ForSlot(ctx context.Context, id slots.ID, role slots.Role) ([]ICEServer, error)
    // ErrDisabled when the kill switch is on or no key is configured; ErrSlotCap after turn.maxMintsPerPeerPerSlot;
    // ErrDailyCap after turn.dailyMintCap mints in the current UTC day (also flips the kill switch until midnight UTC).
func (s *Service) RevokeSlot(ctx context.Context, id slots.ID)   // revoke every username minted for the slot
func (s *Service) SetKillSwitch(on bool)
```

### `signal`

```go
type Hub struct{}
func NewHub(store *slots.Store, c clock.Clock, m *metrics.M) *Hub
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request)   // mounted at /ws after the origin check
func (h *Hub) Drain(ctx context.Context)                            // see below
func (h *Hub) Draining() bool                                       // true once Drain was called; stays true
```

Per connection: `c.SetReadLimit(signalling.maxMessageBytes)`; protocol ping every `pingMs`, close if no pong
within `pongTimeoutMs`; every write has a `writeTimeoutMs` context; one reader goroutine and one writer
goroutine fed by a buffered channel of capacity `queuePerSlot`. A full channel closes with `1008 queue_full`.
Resume tokens are 8 random bytes, valid `resumeTokenTtlMs` after a disconnect, bound to (slot, role).

Further hub rules (tests in `signal/hub_test.go` pin each one):

- `join` and `rejoin` attempts are rate limited per `ClientIP` at `rate.claimJoinPerMinPerIp` (the hub's own
  limiter). Over the limit: `{"t":"err","code":"rate_limited"}`, close `4008`.
- A `msg` whose `d` is longer than 12,288 bytes gets `{"t":"err","code":"too_large"}`, close `1008`. A whole
  frame over `signalling.maxMessageBytes` is closed `1009` by the WebSocket library.
- After `joined`, a connection may send `signalling.maxMsgsPerSec` messages a second (bursts of twice that, for the candidates a client flushes on `joined`);
  over that: `{"t":"err","code":"rate_limited"}`, close `4008`. A slot relays at most
  `signalling.maxBytesPerSlot` bytes of `d` over its life, both directions together; the `msg` that goes over
  gets `{"t":"err","code":"too_large"}`, close `1008` (security.md T12: no bulk data through the host).
- An `active` slot with no socket on either side for `slot.unattendedActiveMs` closes with reason `ttl`, so
  tabs closed without a `bye` cannot hold the owner's slots until the hard cap. The window is far longer than
  a resume token's because a slot close revokes TURN (T13): a relayed transfer must outlive a tunnel outage
  that takes both signalling sockets down.
- A `rejoin` with a valid, unused resume token is accepted even while the old socket of that role is still
  attached (its network died without a close). The old socket is closed `1000` with reason `replaced`, the new
  one takes over, and the other peer receives no `peer` notice.
- `Drain` sets `Draining`, refuses every later `join`/`rejoin` with close `1012`, and waits. It returns as soon
  as no connections remain, or when its context ends, in which case it first closes every remaining connection
  with `1012`. It leaves no goroutines behind.

## 2. HTTP API

All JSON. Errors are `{"error":"<code>"}` with the status shown. Every state-changing route goes through
`SameOriginGuard`.

Rate limits, all keyed by `ClientIP`, each route with its own limiter; over the limit is 429 `rate_limited`:

| Route | Limit |
|---|---|
| `POST /api/login` | `LoginThrottle`: `rate.loginFailuresPer15MinPerIp` failures per IP, then 429; above `rate.loginGlobalPerHourBeforeDelay` attempts per hour globally, each attempt is delayed `rate.loginGlobalDelayMs` (never refused) |
| `POST /api/slots` | `rate.createPerMinPerIp`; with an invite also `rate.inviteRedeemPerHourPerIp` |
| `POST /api/slots/{slotId}/claim` | `rate.claimJoinPerMinPerIp` |
| `POST /api/turn` | `rate.turnPerMinPerIp` |
| `GET /ws` (`join`, `rejoin`) | `rate.claimJoinPerMinPerIp`, enforced by the hub (section 1 `signal`) |
| everything else | not rate limited (`/healthz`, static files, `/api/session`, `/api/logout`, owner-only `/api/invites*`) |

| Method and path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `POST /api/login` | none | `{"passphrase":string}` | 204, sets cookie | 401 `bad_credentials`, 429 `rate_limited` |
| `POST /api/logout` | owner | none | 204, clears cookie | |
| `GET /api/session` | none | | 200 `{"owner":true}` | 401 `no_session` |
| `POST /api/slots` | owner cookie **or** `Authorization: Invite <token>` | none | 201 `{"slotId","senderToken","expiresAt"}` | 401, 403 `invite_used`, 429, 503 `capacity` (global slot cap, or the server is draining) |
| `POST /api/slots/{slotId}/claim` | none | none | 200 `{"receiverToken"}` | 404 `slot_not_found`, 409 `already_claimed`, 410 `slot_expired`, 429 |
| `POST /api/turn` | slot token | `{"slotId","role","token"}` | 200 `{"iceServers":[...],"ttl":21600}` | 403 `bad_token`, 409 `not_paired`, 429 `slot_cap`, 503 `relay_disabled` (kill switch, no key, or the daily mint cap: `ErrDisabled` and `ErrDailyCap` both map here) |
| `POST /api/invites` | owner | `{"label"?:string ≤ 60}` | 201 `{"inviteId","token","expiresAt"}` | 401 |
| `GET /api/invites` | owner | | 200 `[{"inviteId","label","expiresAt","used"}]` | 401 |
| `DELETE /api/invites/{id}` | owner | | 204 | 401, 404 |
| `GET /ws` | slot token in `join` | WebSocket | | close codes, protocol.md 2 |
| `GET /healthz` | none | | 200 `ok` | |

Ids and tokens travel as base64url of 16 bytes (22 characters). The invite URL is built by the client as
`<origin>/i/<token>` and never logged by the server.

## 3. Static files and headers

- `index.html`, `/sw.js`: `Cache-Control: no-cache`. Hashed assets under `/assets/`: `public, max-age=31536000,
  immutable`. Fonts under `/fonts/`: same as assets.
- SPA fallback: `/r/*` and `/i/*` serve `index.html`.
- Headers on every HTML response (security.md 4 holds the exact strings):
  `Content-Security-Policy`, `Content-Security-Policy-Report-Only` (Trusted Types trial),
  `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Permissions-Policy`,
  `Cross-Origin-Opener-Policy: same-origin`, `Cache-Control: no-transform` added to the above.
- `Strict-Transport-Security` is set by Cloudflare, not here.

## 4. Process

- `beamapp serve -config /usr/local/etc/beamapp/config.json`. Binds `config.Listen` (default
  `127.0.0.1:8791`). Refuses to bind a non-loopback address unless `config.Dev` is true.
- Metrics listener `127.0.0.1:9091` (`/debug/vars`). Never routed through the tunnel.
- `beamapp passwd -config ...` prompts twice (no echo), writes the PHC hash into the config file atomically
  (write temp, fsync, rename), mode 0600.
- SIGTERM: `Hub.Drain` with a context of `config.DrainTimeout()` (`server.drainMs`; in dev, `drainMs` from the
  config file when set, so the smoke test is fast). While draining, `POST /api/slots` answers 503 `capacity` and
  the hub refuses joins. After `Drain` returns, the metrics listener closes and `http.Server.Shutdown` runs with
  a fresh 5 s context. Exit 0.
- Logs: `log/slog` JSON to stderr. Allowed fields: `event`, `slot` (first 4 characters of the id), `reason`,
  `status`, `dur_ms`, `version`. Never IPs, tokens, invite tokens, passphrases, `d` payloads.

## 5. Config file

```json
{
  "listen": "127.0.0.1:8791",
  "origin": "https://beam.ashwinsathian.com",
  "ownerHash": "$argon2id$v=19$m=65536,t=3,p=1$...",
  "turn": { "enabled": true, "keyId": "", "apiTokenFile": "/usr/local/etc/beamapp/turn.token" },
  "metricsListen": "127.0.0.1:9091",
  "dev": false
}
```

The TURN API token lives in its own file (mode 0600, owner `_beamapp`), never in `config.json` and never in
the LaunchDaemon plist (plists in `/Library/LaunchDaemons` are world-readable). `Load` refuses to start if
either file is readable by group or other, unless `dev` is true (test fixtures live in git with default modes).
The e2e fixture `testdata/e2e/config.json` holds the hash of the test passphrase `correct horse battery staple`
(PHC string: argon2id, standard base64 without padding for salt and hash, as produced by `golang.org/x/crypto/argon2`). `origin` is the only place the public hostname appears;
moving to another domain later is a config change.

## 6. Contract additions (locked after the contract-test pass; extend sections 1 to 5)

These were found while writing the Go contract tests and are now part of the contract. The skeletons and tests
in `server/internal/` already use them.

**slots.** `ErrBadState` ("transition not allowed from the current state; nothing changes").
`SenderJoined` on a slot that is already `paired` or `active` is a no-op returning nil (the receiver claimed
first).

**auth.** Constructors and helpers: `NewSessions(c clock.Clock) *Sessions`, `NewInvites(c clock.Clock) *Invites`,
`NewLoginThrottle(c clock.Clock) *LoginThrottle`, `(*LoginThrottle).Before(ip string) (time.Duration, error)`
(returns the delay to apply, or `ErrThrottled`), `(*LoginThrottle).Failed(ip string)`,
`CookieName(dev bool) string`, `SessionCookie(id string, expires time.Time, dev bool) *http.Cookie`,
`ClearSessionCookie(dev bool) *http.Cookie`, error `ErrBadHash`. `Invite` has fields `ID`, `Label`, `ExpiresAt`,
`Used`. `SameOriginGuard(allowed ...string)` is variadic: production passes exactly `config.origin`, dev adds the
Vite origins (see dev origins below). The `/ws` origin check uses the same set.

**config.** `SetOwnerHash(path, phc string) error`: atomic, preserves other fields, mode 0600 and the file's
owner and group. Errors: `ErrOriginRequired`, `ErrListenNotLoopback`, `ErrInsecureFile`, `ErrTurnConfig`.
`origin` must be `https://` unless `dev` is true and the host is `localhost` or `127.0.0.1`.

**httpapi.** `type Deps struct{...}` (store, sessions, invites, throttle, turn service, hub, config, clock,
metrics) and `NewRouter(d Deps) http.Handler`. Request bodies are limited to `MaxBody = 4096` bytes; larger
gets 413 `too_large`. Additional error rows: unknown or malformed invite → 401 `unauthorized`; expired invite →
403 `invite_expired`; per-IP slot cap → 429 `too_many_slots`; bad JSON → 400 `bad_request`; cross-origin `/ws`
→ 403 `bad_origin`; unknown route → 404 `not_found`; wrong method → 405 `method_not_allowed`.

**web.** `Embedded() fs.FS`, `New(fsys fs.FS, origin string, dev bool) http.Handler`,
`CSP(origin string, dev bool) string`, `SetSecurityHeaders(h http.Header, origin string, dev bool)`. `/sw.js`
also sends `Service-Worker-Allowed: /`. Static files outside `/assets/` and `/fonts/` get
`public, max-age=3600`. A missing build (empty `dist`) returns 503 with a plain message.

**turn.** Error `ErrUpstream` for Cloudflare failures. The daily-cap kill switch resets at the next UTC midnight;
`ForSlot` returns `ErrDisabled` while it is on.

**Ports.** Production: `127.0.0.1:8791`, metrics `127.0.0.1:9091` (8787 is taken on this Mac by another
service). Development and e2e: `127.0.0.1:8792`, metrics `127.0.0.1:9092`, so a running production daemon and
a dev session never collide.

**Dev origins.** When `dev` is true the allowed origin set is `config.origin` plus `http://127.0.0.1:5173` and
`http://localhost:5173` (the Vite dev server, which proxies `/api` and `/ws`). The dev CSP `connect-src` is
`'self' ws://127.0.0.1:5173 ws://localhost:5173 <origin-ws>` (for the e2e origin `http://127.0.0.1:8792`:
`'self' ws://127.0.0.1:5173 ws://localhost:5173 ws://127.0.0.1:8792`). In production the set is exactly
`{config.origin}` and the CSP never mentions 5173.

**Dev drain.** `config.drainMs` (milliseconds) overrides `server.drainMs` only when `dev` is true;
`Config.DrainTimeout()` returns the effective value.

**passwd.** Run as `sudo beamapp passwd -config ...` (root can read the owner's terminal; `_beamapp` cannot).
`SetOwnerHash` keeps the file owned by `_beamapp`.

**Tunnel.** Each app on this Mac has its own `cloudflared` tunnel. BeamApp gets a dedicated `beamapp` tunnel run
as a LaunchDaemon (ADR-0011), not an extra ingress rule on another app's tunnel, so restarting another app's
tunnel never drops BeamApp's sockets.
