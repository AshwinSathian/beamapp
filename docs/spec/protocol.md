# Wire protocol

Status: locked for protocol version 1. Numeric values come from `spec/params.json`; this document names them.
Crypto details are in `crypto.md`. Algorithms that use these messages are in `engine.md`.

## 1. Layers

| Layer | Transport | Who can read it |
|---|---|---|
| HTTP API | HTTPS to the Go server (`server.md`) | server |
| Signalling envelope | WebSocket `/ws`, JSON text frames | server sees the envelope only |
| Signalling payload `d` | inside the envelope | plain hello/confirm: anyone on path; sealed: peers only |
| Data channel frames | WebRTC data channel `"beam"`, binary | peers only |

## 2. Signalling envelope (JSON over WebSocket)

Every client message is one JSON object, at most `signalling.maxMessageBytes` (16 KiB) as UTF-8.

Client to server:

| `t` | Fields | Meaning |
|---|---|---|
| `join` | `slot` (b64u 16 B), `role` (`"s"` or `"r"`), `tok` (b64u 16 B), `proto` (int), `build` (string ≤ 64) | Attach to a slot. First message on every socket. |
| `rejoin` | `resume` (b64u 8 B), `proto`, `build` | Reattach after a dropped socket, within `resumeTokenTtlMs`. |
| `msg` | `d` (string ≤ 12 KiB) | Forward `d` to the other peer. |
| `active` | none | The data channel is open (moves slot to `active`). |
| `bye` | `reason` (`done`, `cancel`, `error`) | Leaving deliberately. |
| `ping` | none | App-level keepalive (server also pings at protocol level). |

Server to client:

| `t` | Fields | Meaning |
|---|---|---|
| `joined` | `peer` (bool), `resume` (b64u 8 B) | Attached. `peer` says whether the other side is present. |
| `peer` | `state` (`"present"` or `"gone"`) | The other side attached or detached. |
| `msg` | `d` | Forwarded from the other peer, unchanged. |
| `err` | `code` (see 2.1) | Followed by a close. |
| `pong` | none | Reply to `ping`. |

Close codes: `1008` policy violation, `1012` server restarting (drain), `4001` protocol version not accepted
(client shows "Reload to update"), `4004` slot not found or expired, `4008` rate limited, `4009` role already
attached.
`1009` is sent by the WebSocket library for a message larger than `signalling.maxMessageBytes`.

Resume tokens: `joined.resume` is single use and replaced on every `join` and `rejoin`. An expired or already
used token gets `{t:"err",code:"bad_token"}` and close `1008`; the client then re-runs `join` with its slot
token (and the handshake, if the peer is gone).

### 2.1 Error codes

`bad_message`, `bad_token`, `slot_not_found`, `slot_expired`, `role_taken`, `proto_unsupported`,
`rate_limited`, `queue_full`, `too_large`.

### 2.2 Rules

- The server never parses `d`. It forwards it only between the two peers of the same slot.
- If the other peer is absent, the server queues up to `signalling.queuePerSlot` (32) messages per direction
  and delivers them on attach. Overflow closes the sender of the overflowing message with `1008 queue_full`.
- `proto` must be in `[protocol.minAcceptedVersion, protocol.version]`, otherwise close `4001`.
- After `joined`, at most `signalling.maxMsgsPerSec` messages a second (else `rate_limited`, close `4008`), and
  at most `signalling.maxBytesPerSlot` bytes of `d` per slot over its life (else `too_large`, close `1008`).

## 3. Signalling payload `d`

`d = b64u(kind || body)`. Kind `0x00` is plain JSON (`body = utf8(JSON)`). Kind `0x01` is sealed
(`body = u64be(seq) || ciphertext`, crypto.md 5). Any other kind is `ProtocolError('bad_kind')`.

### 3.1 Plain messages (kind 0x00), in order

| `type` | Fields | From |
|---|---|---|
| `hello` | `pk` (b64u, 65 B), `proto`, `build` | both, once, as soon as the socket joins |
| `confirm` | `tag` (b64u, 32 B) | both, once, after deriving keys |

A plain message of any other type, or a second `hello`, is a protocol error.

### 3.2 Sealed messages (kind 0x01)

| `type` | Fields | From | When |
|---|---|---|---|
| `peerInfo` | `label` (string ≤ 80, e.g. "Chrome on macOS") | both | right after both confirms verify; the receiver's label appears in the sender's Allow prompt, the sender's label on the receiver's screens |
| `allow` | none | sender | owner pressed Allow |
| `deny` | none | sender | owner pressed Deny (receiver shows "The sender declined") |
| `sdp` | `sdp` (`RTCSessionDescriptionInit`) | sender sends offers, receiver sends answers | after `allow` |
| `ice` | `candidate` (`RTCIceCandidateInit` or `null` for end-of-candidates) | both | trickle |
| `needRelay` | none | either | ICE did not connect within `turnFallbackAfterMs` (engine.md 7) |
| `cancel` | `reason` | either | before the data channel exists |

The sender creates the data channel and every offer (including ICE restarts). The receiver only answers.

## 4. Data channel frames

Channel: `pc.createDataChannel('beam', { ordered: true })` created by the sender. `binaryType = 'arraybuffer'`.
Reliable and ordered (no `maxRetransmits`, no `maxPacketLifeTime`). One RTCDataChannel message is exactly one
frame.

```
offset size field     value
0      1    ver       1
1      1    type      1 = DATA, 2 = CTRL
2      1    flags     bit 0 = isFinal (DATA only); all other bits 0
3      1    reserved  0
4      4    fileIdx   u32be, index of the file in manifest order (CTRL: 0)
8      4    epoch     u32be (CTRL: 0)
12     8    chunkIdx  u64be (CTRL: seq)
20     4    ctLen     u32be, length of the ciphertext including the 16-byte tag
24     ...  ciphertext || tag   (ctLen bytes)
```

Validation on receipt, in this order, each failure being `ProtocolError` with the given code:

1. `byteLength >= 24 + 16` else `short_frame`.
2. `ver == 1` else `bad_version`; `type in {1,2}` else `bad_type`; `reserved == 0` and unknown flag bits 0
   else `bad_flags`.
3. `ctLen == byteLength - 24` else `bad_length`; `ctLen <= frame.chunkPlaintext + 16` else `too_large`.
4. CTRL: `fileIdx == 0`, `epoch == 0`, `flags == 0` else `bad_ctrl_header`.

At connect the client asserts `pc.sctp.maxMessageSize >= frame.maxMessage` (65,536). If the property is
absent (some browsers), assume 65,536, which passes. A smaller value aborts with "This browser can't transfer
files with BeamApp".

## 5. Control messages (inside CTRL frames)

JSON objects with a `type` field. Unknown `type` is `ProtocolError('unknown_ctrl')`; any other malformed field is
`ProtocolError('bad_message')`. Field limits are enforced before use. Senders serialise with `type` first, then
fields in the order of the table below (the test vectors depend on it); receivers must not depend on key order.

| `type` | Fields | From | Notes |
|---|---|---|---|
| `open` | `commit` (b64u 32 B), `proto`, `build` | both, first frame on every new channel | crypto.md 8 |
| `manifest` | `page` (int ≥ 0), `pages` (int ≥ 1), `entries` (array, see 5.1) | sender | pages in order, each ≤ `pageMaxBytes` |
| `accept` | `window` (int 1..`transfer.windowChunks`; receivers send exactly `windowChunks`), `verify` (bool) | receiver | after the user pressed Save and the sink is ready; `verify` asks the sender for BLAKE3 digests in `done` (sinks.md 6) |
| `decline` | none | receiver | user dismissed the offer |
| `ack` | `fileIdx` (int), `next` (int, next chunk index expected) | receiver | engine.md 4; the final ack is `{fileIdx: fileCount, next: 0}` |
| `resume` | `epoch` (int) | sender | first frame after `open` on a reconnected channel |
| `position` | `fileIdx`, `next` | receiver | reply to `resume` |
| `fileFailed` | `fileIdx`, `reason` (`changed`, `unreadable`, `too_large_for_sink`, `write_failed`) | either | the file is skipped and the transfer continues, except `write_failed`, which the receiver follows with `cancel{error}` (engine.md 4) |
| `text` | `body` (string, ≤ `transfer.textMaxBytes` UTF-8) | sender | text or clipboard send |
| `cancel` | `reason` (`user`, `error`) | either | ends the transfer |
| `done` | `digests` (optional array of `{fileIdx, blake3}` with b64u 32 B) | sender | after the final `ack` |

### 5.1 Manifest entries

```json
{ "i": 0, "kind": "file", "id": "<b64u 16 B>", "path": "photos/a.jpg", "size": 12345, "mtime": 1731234567000 }
{ "i": 1, "kind": "dir",  "path": "photos/empty" }
```

- `i` is the entry index, contiguous from 0 across pages. For files, `i` is the `fileIdx` used in frames.
- `path` uses `/` separators, is relative, NFC-normalised by the sender, and is sanitised again by the receiver
  (sinks.md 5). Limits from `manifest.*`.
- `size` is an integer `0 ≤ size ≤ manifest.maxFileSize`. `mtime` is milliseconds since the epoch or absent.
- The receiver rejects a manifest whose total entries exceed `manifest.maxEntries`, whose depth exceeds
  `maxDepth`, or whose pages arrive out of order.

## 6. Versioning

`protocol.version` is sent in `join`, `hello` and `open`. The server enforces the range. Peers must have equal
versions: on mismatch in `hello`, the newer side shows "The other device needs to reload BeamApp" and the
older side shows "Reload to update". Any change to this document, `crypto.md` or the frame layout bumps
`protocol.version`.
