# Frontend application

Status: locked. Visual design, components, screens, motion and copy are specified in `docs/design/` and are
binding: build to the prototype in `design/prototype/`. This document covers structure and behaviour.

Stack: Svelte 5 (runes only), TypeScript strict, Vite 8. No router library, no state library, no CSS framework,
no component library. Runtime dependencies are exactly those in `web/package.json` `dependencies`.

## 1. Source layout

```
web/src/
  main.ts                    mount App, register service worker
  app/router.ts              tiny history router (section 2)
  app/env.ts                 capability detection shared by UI and sinks
  flows/sender.ts            pure reducer: SenderState x SenderEvent -> SenderState (+ effects list)
  flows/receiver.ts          pure reducer for the receiver
  flows/*.test.ts            reducer tests (every transition, every error)
  flows/sender.svelte.ts     runes wrapper: $state around the reducer, runs effects
  flows/receiver.svelte.ts
  net/api.ts                 typed fetch wrappers for server.md 2 (no retries except where stated)
  net/signalling.ts          SignallingClient (section 4)
  net/peer.ts                PeerLink: RTCPeerConnection + data channel + TURN fallback (engine.md 7)
  workers/crypto.worker.ts   hosts the engine and the key schedule
  workers/rpc.ts             typed request/response + event messages between main thread and worker
  sinks/                     sinks.md
  sw/sw.ts                   service worker (sinks.md 3)
  engine/                    engine.md (pure)
  ui/                        Svelte components (docs/design/components.md) and screens (docs/design/screens.md)
  styles/                    tokens.css, base.css, fonts.css, motion.css (owned by the design system)
```

## 2. Routes

| Path | Screen | Notes |
|---|---|---|
| `/` | Send home, for everyone (ADR-0013) | no network call until Create link |
| `/r/<slotId>` with `#<K_link>` | Receive | fragment read once, then `history.replaceState(null, '', location.pathname)` before any network call. Restored (`restoreLink`) only when the receiver stops before any network call because this browser can't receive: `in_app_browser` or `webrtc_unavailable` |
| anything else | Not found | `/login`, `/invites` and `/i/*` were removed with ADR-0013; the server answers 404 for them |

The router (`app/router.ts`) is a plain TypeScript module: a `Router` class holding the current route, updated on
`popstate` and by `navigate(path)`, with `onChange` listeners. `App.svelte` mirrors it into a `$state`. No hash
routing (the hash carries `K_link`).

**Keeping the link usable when this browser can't receive.** In-app browsers and browsers with WebRTC blocked
stop on the first screen without claiming the slot. Because the fragment was already stripped, the receiver flow
emits `restoreLink`, which puts `#<K_link>` back with `history.replaceState`, so "Open in browser" and the
browser's own share menu carry a working link. The screen's Copy link builds `<origin>/r/<slotId>#<K_link>` from
memory (`receiveUrl`). Nothing is restored after a claim: a claimed link is already used.

The receiver landing names no person. It shows the host (`beam.ashwinsathian.com`) as the trust cue.

## 3. Flows

The two flows are explicit state machines. The reducers are pure and fully unit-tested; the `.svelte.ts`
wrappers only hold state and run effects (network, worker, sinks). Components read state and dispatch events;
they never call the network or the worker directly.

Sender states: `pick → creating → sharing → handshaking → allowPrompt → connecting → offering → sending →
done | partial | failed | cancelled`. Receiver states: `landing → claiming → handshaking → waitingAllow →
connecting → reviewing → choosingDestination → receiving → done | failed | declined | cancelled`.

User-visible stages map onto these: **Waiting** → **Connecting** → **Sending** or **Receiving** → **Done**
(`senderStage`/`receiverStage`, docs/design/screens.md 1). Sub-text under the stage names the internal step in
plain words (docs/design/copy.md).

Each failed state carries an `ErrorCode` from the catalog in `docs/design/copy.md`; the UI renders the matching
ErrorPanel with its recovery action. No raw error message ever reaches the screen.

## 4. Net layer contracts

```ts
export class SignallingClient {
  constructor(o: { origin: string; slotId: string; role: 's' | 'r'; token: string; proto: number; build: string });
  connect(): Promise<{ peerPresent: boolean }>;
  send(d: string): void;
  onMessage(cb: (d: string) => void): void;
  onPeer(cb: (present: boolean) => void): void;
  onClosed(cb: (code: number, reason: string) => void): void;   // after rejoin attempts are exhausted
  markActive(): void;
  bye(reason: 'done' | 'cancel' | 'error'): void;
}
// Reconnect: on unexpected close, rejoin with the resume token after 250 ms, 500 ms, 1 s, 2 s, 4 s (then give up
// within resumeTokenTtlMs). Messages sent while disconnected are queued in order and flushed on rejoin.

export class PeerLink {
  constructor(o: { role: 's' | 'r'; sendSignal: (msg: SealedSigMessage) => void; fetchTurn: () => Promise<RTCIceServer[]> });
  handleSignal(msg: SealedSigMessage): Promise<void>;     // sdp, ice, needRelay
  start(): Promise<void>;                                   // sender: create DC + offer; receiver: wait
  readonly channel: Promise<RTCDataChannel>;                // resolves when the DC opens (and again after rebuild, via onRebuilt)
  onPath(cb: (p: 'direct' | 'relayed') => void): void;
  onRebuilt(cb: (dc: RTCDataChannel) => void): void;      // new PC + DC after a hard failure
  close(): void;
}
```

## 5. Rules that bind every component

- Colours, sizes, radii, durations and easings only through tokens (`var(--b-*)`). No hex, no raw `px` for
  type, no ad-hoc durations.
- No static `style="..."` attributes (CSP, security.md 4). Use classes or `style:prop={...}`.
- No `{@html}`. No `console.*` except `console.error('<fixed message>')`.
- Every interactive element has an accessible name; focus is visible; keyboard works for every flow;
  focus moves to the new stage heading on stage change; progress announces at most every 10%.
- Progress and speed update at most once per animation frame, with tabular numerals.
- Filenames render inside `<bdi>`.
- Anything heavier than 5 KB gzipped that the first screen does not need (QR generator, zip, BLAKE3, QR
  scanner) is loaded with dynamic `import()` when first needed.

## 6. Mobile

- Screen Wake Lock requested when sending or receiving starts, re-requested on `visibilitychange` to visible,
  released on done.
- While sending or receiving on a phone, a full-width banner says "Keep this screen open until it's done."
- Leaving the page mid-transfer triggers `beforeunload` confirmation on desktop only.
- On iOS the picker uses `<input type=file multiple>` without `webkitdirectory`; the sender screen shows
  "Choose from Files to send originals" (product.md lossless contract).

## 7. Contract additions (locked after the contract-test pass)

The header comments of these files are part of the specification and hold the exact wording; tests encode them.

- **Flows** (`flows/sender.ts`, `flows/receiver.ts`): reducers are pure `(state, event) → { state, effects }`; an
  illegal event returns the same state object and no effects. Terminal effects run in a fixed order
  (`cancelTransfer`, `releaseWakeLock`, `bye`), except sender `deny` and receiver `decline`. `pickDestination` runs
  synchronously inside the Save click. Receiver: `failed(link_invalid)` is checked before `failed(in_app_browser)`;
  `pickerCancelled` and `folderBlocked` return to `reviewing` (the latter with a notice); a text-only session goes
  `connecting → done`; read-back `verified` results are accepted after `done`. Phase names match
  `docs/design/screens.md` section 1; user-visible stages are Waiting → Connecting → Sending/Receiving → Done.
- **Error mapping** (`flows/errors.ts`): `HandshakeError → confirm_failed`; `ProtocolError('declined'|'cancelled')
  → cancelled_by_peer`; other `ProtocolError → unexpected`; `SinkError`: `disk_full`, `folder_blocked`,
  `too_large_for_browser` keep their code, `permission → permission_denied`, others `→ write_failed`.
  `AppError(code)` carries an `ErrorCode`.
- **HTTP to ErrorCode** (`net/api.ts` header): 502/503/504/520–530 and network failure → `host_offline`;
  `createSlot` 503 `capacity` → `rate_limited`; `/api/turn` 429 `slot_cap` and 503 `relay_disabled` →
  `connect_failed_relay_off`, and so does any other 429 on `/api/turn` (the per-minute or per-day relay limit: the relay is off for this address for now).
- **Signalling client** (`net/signalling.ts` header): close/err codes map through `closeToErrorCode`; 4001, 4004 and
  4009 are fatal (no retry); `bad_token` on rejoin makes the next attempt a full `join`; `onPeer` fires on every
  successful rejoin but not on the first connect; `SeqGuard` enforces strictly increasing sealed `seq`.
- **ICE policy** (`net/peer.ts` header, extends engine.md 7): the disconnected-over-5 s restart is sender-only and
  independent of relay; `failed` during a relay restart waits; `failed` after a restart rebuilds (sender only);
  the path tag reports its first value immediately, then debounces changes by 2 s.
- **Worker RPC** (`workers/rpc.ts`): typed `WorkerMethods`, `MainMethods`, `MainEvents`, `WorkerEvents`; errors keep
  their class and code across the boundary; unknown method → `ProtocolError('unknown_method')`; sink calls go from
  the worker to the main thread.
- **Router** (`app/router.ts`): trailing `/` ignored; slot ids must be 22 base64url characters
  (else `notFound`); a fragment that does not decode to 16 bytes gives `kLink: null` → `link_invalid`; any hash is
  stripped; `popstate` ignores the hash.
- **Leaving the sender page** (`ui/App.svelte`): `pagehide` calls `SenderSession.leave()`: it dispatches `cancel`
  and `SenderDeps.leave()` sends `bye` at once, without waiting for queued sealed messages, in a live send and in
  the done grace. A slot nobody claimed closes on that `bye` (server.md 1 `slots`) and stops counting against the
  address's `slot.perIpMax`; a claimed one closes when the receiver leaves too. If the socket is not open
  yet, or the browser unloads first, the slot TTL frees it.
- **Env** (`app/env.ts`): `inAppName` gives the display name used in the `in_app_browser` copy's `{app}` placeholder.
- **Receiver initial checks** (`flows/receiver.ts`): first match wins: `link_invalid`, `in_app_browser`,
  `webrtc_unavailable`; `initialReceiverEffects` returns `[restoreLink]` for the last two (section 2).
- **Lost session** (`net/signalling.ts`): a 4004 on a full `join` after the client had been joined means the server
  restarted; `onClosed(4004, 'session_lost')` maps to `host_offline`. `openSealedSig` is the only path that opens
  sealed signalling (`SeqGuard.check` before `openSig`, `commit` after).
- **Buffer ownership** (`sinks/swstream.ts`, `workers/rpc.ts`): a `Uint8Array` spanning its whole buffer is
  transferred and must not be touched again; a view into a larger buffer is copied before transfer.

## 8. Explicit constants

These values are not in `spec/params.json` because they are UI or platform policy, not protocol. Each is defined
once as a named exported `const` in the owning module and imported everywhere else.

| Constant | Value | Module |
|---|---|---|
| `DISCONNECTED_RESTART_MS` | 5,000 | `net/peer.ts` (sender `restartIce` after `disconnected`) |
| `PATH_DEBOUNCE_MS` | 2,000 | `net/peer.ts` (Direct/Relayed tag) |
| `STUN_SERVERS` | `[{ urls: 'stun:stun.cloudflare.com:3478' }]` | `net/peer.ts` |
| `SW_PING_TIMEOUT_MS` | 1,000 | `sinks/select.ts` (`detectCapabilities` default `timeoutMs`) |
| `OBJECT_URL_REVOKE_MS` | 60,000 | `sinks/blob.ts` |
| `READBACK_SLICE_BYTES` | 4 MiB (4,194,304) | `sinks/fsa.ts` (read-back verification, sinks.md 6) |
| `OPFS_SINK_ENABLED` | `false` until the manual Safari run passes | `flows/receiver.browser.ts` (sinks.md 1b) |
| `OPFS_NAME_PREFIX` | `beam-` | `sinks/opfsStore.ts` (re-exported by `sinks/opfs.ts`) |
| `OPFS_PROBE_TIMEOUT_MS` | 3,000 | `sinks/opfs.ts` (`probeOpfs`) |
| `OPFS_CLEANUP_DELAY_MS` | 600,000 | `sinks/opfs.ts` (staged file removed this long after Close; also the object-URL life after Close) |
| `SW_MISSED_PONGS` | 2 | `sinks/swstream.ts` (unanswered liveness pings before a stream counts as lost, sinks.md 3) |
| `FILE_DONE_BATCH_MS` | 50 | `flows/receiver.deps.ts` (fileDone events reach the receiver flow in batches; any other event flushes the batch first) |
| `STALE_FILE_READS` | `true` on Firefox | `workers/crypto.worker.ts` (Firefox hands over a changed file's new bytes without an error, so each file over one chunk is re-read and compared before its final chunk; for a very large file the final chunk waits for that full re-read) |
| `VERIFY_AFTER_SAVING` | `true` | `app/verify.ts` (read-back verification offered; needs `'wasm-unsafe-eval'`, security.md 4) |
| `RATE_LIMIT_WAIT_S` | 60 | `flows/errors.ts` (copy.md 7 `rate_limited`: Try again enabled after this) |
| `SENDER_DONE_GRACE_MS` | 30,000 | `net/channelBridge.ts` (sender keeps a finished run for a rebuilt channel this long, engine.md 6 rule 4) |

