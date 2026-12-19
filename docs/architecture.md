# Architecture (HLD)

Read `product.md` first. Detailed contracts: `spec/crypto.md`, `spec/protocol.md`, `spec/engine.md`,
`spec/sinks.md`, `spec/server.md`, `spec/frontend.md`, `spec/security.md`. Decisions and their rejected
alternatives: `adr/`.

## 1. System view

```mermaid
flowchart LR
  S[Sender tab] <-->|"WebRTC data channel<br/>E2E AES-GCM frames"| R[Receiver tab]
  S -.->|"relay only if direct fails"| T[(Cloudflare TURN)]
  T -.-> R
  S <-->|"/ws signalling<br/>sealed payloads"| G[beamapp Go binary<br/>127.0.0.1:8791]
  R <-->|"/ws signalling"| G
  G --- CF[cloudflared tunnel] --- E[Cloudflare edge<br/>beam.ashwinsathian.com]
  G -->|"mint and revoke credentials<br/>only after ICE fails"| T
  O[Owner] -->|"login, create slot, invites"| G
```

| Component | Runs where | Responsibility | Never |
|---|---|---|---|
| Web app (Svelte 5) | both browsers | UI, state machines, sink selection | logs secrets, talks to third parties |
| Crypto worker | both browsers | key schedule, seal/open, file reads (sender) | exposes raw keys to the main thread |
| Engine (`web/src/engine`) | inside the worker | sender and receiver algorithms, flow control, resume | touches DOM or WebRTC |
| Net layer (`web/src/net`) | main thread | WebSocket signalling, RTCPeerConnection, TURN fallback | parses file data |
| Sinks (`web/src/sinks`) + service worker | receiver | write files to disk or browser downloads | stage copies in OPFS |
| Go server | owner's Mac | static files, owner auth, slots, signalling relay, TURN minting | sees file bytes, names, keys or SDP |
| Cloudflare TURN | Cloudflare | relays ciphertext when direct fails | can read content |

## 2. Threads in the browser

```mermaid
flowchart TB
  subgraph Main thread
    UI[Svelte UI + stores] --> NET[net: signalling + peer]
    NET --> DC[RTCDataChannel]
    UI --> SK[sinks]
  end
  subgraph Crypto worker
    ENG[engine: SenderEngine or ReceiverEngine]
    KEYS[key schedule + AES-GCM]
    ENG --> KEYS
  end
  subgraph Service worker
    SW[/_stream/ id responses/]
  end
  DC <-->|"frames (transferred ArrayBuffers)"| ENG
  ENG -->|"plaintext chunks"| SK
  SK -->|"MessageChannel + credits"| SW
```

The data channel cannot be moved into a worker in Chrome, so the main thread shuttles frames between
`RTCDataChannel` and the crypto worker with transferable `ArrayBuffer`s (zero copy). The engine sees the
`Channel` interface; the main thread implements it over `postMessage`. Sinks run on the main thread because
File System Access and service-worker messaging need it.

## 3. Transfer lifecycle

```mermaid
sequenceDiagram
  participant O as Sender (owner)
  participant G as Server
  participant R as Receiver
  O->>G: POST /api/slots (owner cookie)
  G-->>O: slotId, senderToken
  Note over O: K_link = 16 random bytes<br/>link = /r/slotId#K_link (QR or copy)
  R->>R: open link, strip fragment, click Receive
  R->>G: POST /api/slots/{id}/claim
  G-->>R: receiverToken
  O->>G: WS join(s)
  R->>G: WS join(r)
  O->>R: hello(pkS)
  R->>O: hello(pkR)
  O->>R: confirm(tagS)
  R->>O: confirm(tagR)
  R->>O: peerInfo (sealed)
  Note over O: Allow prompt, 5-emoji code shown on both
  O->>R: allow (sealed)
  O->>R: sdp offer (sealed), ice...
  R->>O: sdp answer (sealed), ice...
  Note over O,R: STUN only. If not connected in 2.5 s: needRelay, both POST /api/turn, ICE restart with TURN
  O->>R: [DC] open(commit), manifest pages, text?
  R->>R: click Save (picker opens inside the click)
  R->>O: [DC] accept(window, verify)
  loop until last file written
    O->>R: [DC] DATA frames (≤ 256 unacked)
    R->>O: [DC] ack(fileIdx, next) after writes
  end
  O->>R: [DC] done(digests?)
  O->>G: bye(done)
  R->>G: bye(done)
```

## 4. State that matters, and who owns it

| State | Owner | Lifetime |
|---|---|---|
| Slot (state, tokens, TTLs) | Go server memory | ≤ 4 h signalling cap; tombstone 10 min |
| `K_link` | sender tab, receiver tab (from fragment) | the tab |
| Key schedule | crypto worker, each side | the handshake; survives reconnects |
| `epoch`, seq counters | crypto worker | the key schedule; never reset |
| Receiver `position` | receiver engine | the transfer |
| Open sinks | receiver main thread | per file |
| Owner session | server memory + `__Host-s` cookie | 12 h or server restart |
| Invites (M2) | server memory | 24 h or server restart |

Server restart: slots and sessions are lost, signalling sockets close with 1012, clients reconnect with resume
tokens which fail after a restart, so in-flight handshakes fail; transfers whose data channel is already open
keep going because the server is not on the data path.

## 5. Failure modes and responses

| Failure | Detected by | Response |
|---|---|---|
| Direct ICE fails | 2.5 s timer or `failed` | TURN on demand, ICE restart |
| Path change mid-transfer | ICE `disconnected` | `restartIce()`; data channel survives |
| Peer connection dies | `connectionState = failed` after restart | new PC + DC, engine resume by position |
| Signalling socket drops | WS close | `rejoin` with resume token within 120 s; once the rejoin schedule is spent, a fresh client with a full `join` (the server keeps each side's pending frames) |
| Source file changed | `stat()` recheck; on Firefox, which reads changed files silently, a re-read of the bytes before the last chunk (`STALE_FILE_READS`) | `fileFailed{changed}`, continue with other files |
| Disk full / permission revoked | sink write rejects | `fileFailed{write_failed}`, transfer stops with a clear error |
| Tab backgrounded on a phone | `visibilitychange` | wake lock re-request; "Keep this screen open"; resume on return |
| Server down | `/ws` fails | "BeamApp's host is offline. Try again later." |
| TURN disabled or capped | `/api/turn` 503 | "Couldn't connect these two networks directly, and the relay is off right now." |

## 6. Deployment view

One Mac (LaunchDaemon `com.beamapp.server`, user `_beamapp`), a dedicated `beamapp` cloudflared tunnel
(LaunchDaemon `com.beamapp.cloudflared`) routing `beam.ashwinsathian.com → http://127.0.0.1:8791`, Cloudflare TURN key in the owner's
Cloudflare account. Details: `ops/` and `docs/ops/hosting.md`.
