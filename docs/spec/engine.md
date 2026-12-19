# Transfer engine

Status: locked. The engine is pure TypeScript in `web/src/engine/`: no DOM, no WebRTC, no `window`. It runs in
a Worker in the app and in Node under Vitest. IO comes in through the interfaces in section 2, so every
algorithm here is testable with an in-memory loopback (`web/src/engine/testing/loopback.ts`).

Values in `code font` with a dotted path (`transfer.windowChunks`) come from `spec/params.json` via
`web/src/engine/params.ts`.

## 1. Module map and exact public API

Every exported name below is a contract. Tests in `web/src/engine/*.test.ts` import these names. Add private
helpers freely; do not rename or re-shape these.

### `params.ts`

```ts
import raw from '../../../spec/params.json' with { type: 'json' };
export const P: typeof raw;            // re-export, deep-frozen
```

### `errors.ts`

```ts
export class ProtocolError extends Error { constructor(readonly code: string, message?: string) }
export class HandshakeError extends Error { constructor(readonly code: string, message?: string) }
export class SinkError extends Error { constructor(readonly code: string, message?: string) }
```

### `bytes.ts`

```ts
export function concat(...parts: Uint8Array[]): Uint8Array;
export function u32be(n: number): Uint8Array;            // throws RangeError outside 0..2^32-1
export function u64be(n: bigint | number): Uint8Array;   // throws RangeError outside 0..2^64-1; numbers must be safe integers
export function readU32be(b: Uint8Array, off: number): number;
export function readU64be(b: Uint8Array, off: number): bigint;
export function utf8(s: string): Uint8Array;
export function b64uEncode(b: Uint8Array): string;       // base64url, no padding
export function b64uDecode(s: string): Uint8Array;       // throws ProtocolError('bad_base64') on bad input or padding
export function ctEqual(a: Uint8Array, b: Uint8Array): boolean; // constant time for equal lengths; false if lengths differ
export function randomBytes(n: number): Uint8Array;
```

### `kdf.ts`

```ts
export function hmacSha256(key: Uint8Array, msg: Uint8Array): Promise<Uint8Array>;
export function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Promise<Uint8Array>;          // = hmacSha256(salt, ikm)
export function expandLabel(prk: Uint8Array, label: Label, th: Uint8Array): Promise<Uint8Array>; // crypto.md 3
export function deriveFileKey(dataKey: Uint8Array, fileId: Uint8Array): Promise<Uint8Array>;    // crypto.md 6
```

### `handshake.ts`

```ts
export const LABELS = ['sig/s2r','sig/r2s','ctrl/s2r','ctrl/r2s','data/s2r','conf/s','conf/r','commit','sas'] as const;
export type Label = (typeof LABELS)[number];
export type Role = 's' | 'r';
export interface KeySchedule { th: Uint8Array; prk: Uint8Array; keys: Record<Label, Uint8Array> }

export function generateEphemeral(): Promise<{ privateKey: CryptoKey; publicRaw: Uint8Array }>;
export function importPeerPublic(raw: Uint8Array): Promise<CryptoKey>;          // HandshakeError('bad_public_key')
export function ecdh(privateKey: CryptoKey, peerPublicRaw: Uint8Array): Promise<Uint8Array>; // 32 bytes
export function transcriptHash(slotId: Uint8Array, pkS: Uint8Array, pkR: Uint8Array): Promise<Uint8Array>;
export function deriveKeySchedule(i: { kLink: Uint8Array; slotId: Uint8Array; pkS: Uint8Array; pkR: Uint8Array; ikm: Uint8Array }): Promise<KeySchedule>;
export function confirmTag(ks: KeySchedule, role: Role): Promise<Uint8Array>;
export function verifyConfirm(ks: KeySchedule, peerRole: Role, tag: Uint8Array): Promise<boolean>;
export function sasIndices(ks: KeySchedule): number[];   // 5 integers 0..255
export function sasEmoji(ks: KeySchedule): string[];     // via spec/emoji.json
```

### `frames.ts`

```ts
export const FrameType = { DATA: 1, CTRL: 2 } as const;
export type FrameType = (typeof FrameType)[keyof typeof FrameType];
export interface FrameHeader { type: FrameType; isFinal: boolean; fileIdx: number; epoch: number; chunkIdx: bigint; ctLen: number }
export function encodeHeader(h: FrameHeader): Uint8Array;  // 24 bytes, protocol.md 4
export function decodeFrame(frame: Uint8Array): { header: FrameHeader; headerBytes: Uint8Array; ct: Uint8Array }; // validates per protocol.md 4
```

### `aead.ts`

```ts
export type DirTag = 1 | 2;
export function totalChunks(fileSize: number): number;   // max(1, ceil(size / frame.chunkPlaintext))
export function dataNonce(epoch: number, chunkIdx: bigint | number): Uint8Array;
export function seqNonce(dirTag: DirTag, seq: bigint): Uint8Array;
export function dataAad(headerBytes: Uint8Array, fileId: Uint8Array, totalChunks: number, fileSize: number): Uint8Array;

export interface DataSealInput { fileKey: Uint8Array; fileId: Uint8Array; fileIdx: number; epoch: number; chunkIdx: number; fileSize: number; plaintext: Uint8Array }
export function sealData(i: DataSealInput): Promise<Uint8Array>;               // returns the whole frame
export interface DataOpenInput { fileKey: Uint8Array; fileId: Uint8Array; fileSize: number; frame: Uint8Array }
export function openData(i: DataOpenInput): Promise<{ header: FrameHeader; plaintext: Uint8Array }>;
  // Checks, in this order: decodeFrame (protocol.md 4); chunkIdx >= totalChunks -> ('bad_chunk');
  // isFinal != (chunkIdx == totalChunks-1) -> ('bad_final'); decrypt fails -> ('auth_failed');
  // plaintext length wrong for that index -> ('bad_chunk').

export function sealCtrl(key: Uint8Array, dirTag: DirTag, seq: bigint, msg: CtrlMessage): Promise<Uint8Array>;
export function openCtrl(key: Uint8Array, dirTag: DirTag, frame: Uint8Array, minSeq: bigint): Promise<{ seq: bigint; msg: CtrlMessage }>;
  // ProtocolError('replay') if seq < minSeq; ProtocolError('bad_type') if the frame is DATA

export function encodePlainSig(msg: PlainSigMessage): string;
export function sealSig(key: Uint8Array, slotId: Uint8Array, dirTag: DirTag, seq: bigint, msg: SealedSigMessage): Promise<string>;
export function decodeSig(d: string): { kind: 0; msg: PlainSigMessage } | { kind: 1; seq: bigint; ct: Uint8Array };
export function openSig(key: Uint8Array, slotId: Uint8Array, dirTag: DirTag, seq: bigint, ct: Uint8Array): Promise<SealedSigMessage>;
// openSig does not track sequence numbers: net/signalling.ts rejects any seq not strictly greater than the last
// accepted one per direction (ProtocolError('replay')) before calling it.
```

AES keys are imported with `importKey('raw', keyBytes, 'AES-GCM', false, [...])` from `KeySchedule` and
`deriveFileKey` bytes (the test nonce spy identifies keys by those raw bytes). Imported `CryptoKey`s may be cached
for the life of a session in a `Map` keyed by the key's `Uint8Array` object (identity), cleared when the session
ends or the key schedule is replaced. Never key a cache by an encoding of the key bytes (base64, hex), which would
copy key material into immutable strings.

Plaintext length rule for `openData`: every chunk except the last has exactly `frame.chunkPlaintext` bytes;
the last has `fileSize - (totalChunks - 1) * frame.chunkPlaintext` bytes (0 for an empty file).

### `messages.ts`

TypeScript unions for every message in protocol.md 3 and 5 (`PlainSigMessage`, `SealedSigMessage`,
`CtrlMessage`, `ManifestEntry`) plus `parseCtrl(json: unknown): CtrlMessage` and `parseSealedSig(json: unknown)`,
which validate field types and limits. An unknown `type` throws `ProtocolError('unknown_ctrl')`; any other
fault throws `ProtocolError('bad_message')`. Also `parsePlainSig(json: unknown): PlainSigMessage`. Hand-written validators; no
schema library.

### `names.ts`

```ts
export function sanitizeSegment(seg: string): string;          // sinks.md 5 rules; never returns '' (empty becomes '_')
export function splitAndSanitize(path: string): string[];       // SinkError('bad_path') on '..', absolute, drive, empty
export class PathAllocator {                                     // per transfer
  allocate(segments: string[], kind: 'file' | 'dir'): string[]; // NFC + case-fold dedupe, " (1)" suffix before extension
}
```

### `manifest.ts`

```ts
export function paginate(entries: ManifestEntry[]): CtrlManifest[];  // pages respecting pageMaxEntries and pageMaxBytes
export class ManifestAssembler {
  add(page: CtrlManifest): void;          // ProtocolError on order, limits, duplicate index
  get complete(): boolean;
  get entries(): readonly ManifestEntry[];
  get files(): readonly ManifestFileEntry[];  // fileIdx order
  get totalBytes(): number;
}
// Every ManifestAssembler rejection is ProtocolError('bad_manifest').
```

### `sender.ts`, `receiver.ts`: sections 3 to 6. IO interfaces (section 2) live in `io.ts`. Test harness: `testing/loopback.ts`, `testing/transfer.ts`, `testing/vectors.ts`.

## 2. IO interfaces

```ts
export interface Channel {                 // one data channel; the app wraps RTCDataChannel
  send(frame: Uint8Array): void;
  readonly bufferedAmount: number;
  onFrame(cb: (frame: Uint8Array) => void): void;
  onDrain(cb: () => void): void;           // fired at or below transfer.sendResumeBufferedBytes
  onClose(cb: () => void): void;
  close(): void;
}

export interface SourceFile {              // sender side, wraps File
  readonly fileIdx: number;
  readonly fileId: Uint8Array;
  readonly size: number;
  readonly lastModified: number;
  stat(): Promise<{ size: number; lastModified: number }>;
  read(offset: number, length: number): Promise<Uint8Array>;   // rejects on NotReadableError
}

export interface FileSink {                // receiver side, one per file
  write(offset: number, data: Uint8Array): Promise<void>;      // offsets arrive strictly increasing and contiguous
  close(): Promise<void>;                                       // finalise
  abort(): Promise<void>;                                       // discard partial
}

export interface Clock { now(): number; setTimeout(cb: () => void, ms: number): unknown; clearTimeout(h: unknown): void }
```

`Channel.send` after the channel closed throws (as `RTCDataChannel` does). Engines must treat that as "the
connection is gone": never surface it through `onError`, stop sending, and wait for the next `attach`.
`Channel.close` is graceful: frames already passed to `send` are delivered first.

## 3. Sender algorithm (`SenderEngine`)

```ts
export class SenderEngine {
  constructor(o: { ks: KeySchedule; files: SourceFile[]; dirs: string[]; paths: string[]; text?: string; clock: Clock; events: SenderEvents });
  attach(channel: Channel, ks?: KeySchedule): Promise<void>; // first channel or a reconnect (section 6); ks = re-run handshake
  cancel(): void;
  readonly state: 'idle' | 'offering' | 'sending' | 'done' | 'failed' | 'cancelled';
}
export interface SenderEvents {
  onProgress(sentBytes: number, ackedBytes: number, totalBytes: number): void;
  onFileFailed(fileIdx: number, reason: string): void;
  onDone(): void;
  onError(e: Error): void;
}
```

1. Manifest order: entries list files first in `fileIdx` order (`i = fileIdx = k`, `paths[k]` belongs to
   `files[k]`), then empty directories.
   On first `attach`: send `open`, then `text` if any, then every manifest page. Text goes first so the
   receiver has it by the time the manifest is complete. Wait for `accept` (or `decline`). A manifest with zero
   files needs no `accept`: the receiver answers the complete manifest with the final ack (section 4 rule 6).
2. Sending loop, one file at a time in `fileIdx` order, chunks in index order, crossing file boundaries
   without waiting:
   - Send only while `inFlight < accept.window` and `channel.bufferedAmount <= transfer.sendPauseBufferedBytes`.
     Otherwise wait for `ack` or `onDrain`.
   - Before reading chunk `c` of a file where `c % transfer.sourceRecheckChunks == 0`, before the first read
     after any `attach`, and before sealing the final chunk of every file, call `stat()`. (The final-chunk check
     is what stops a file that changed between periodic rechecks from completing as a mix of old and new bytes.) If `size` or `lastModified` differs from the manifest, send
     `fileFailed{changed}`, emit `onFileFailed`, skip to the next file. A rejected `read` does the same with
     `unreadable`, or with `changed` when a `stat()` right after it shows the file changed (WebKit rejects
     reads of an edited file and reports its new `lastModified`).
   - Encrypt with `sealData` under the current `epoch`. Keep up to `transfer.encryptInFlight` seals pending.
   - Record `(fileIdx, chunkIdx)` in the in-flight queue.
3. On `ack{fileIdx, next}`: remove every in-flight entry before that position. `inFlight` is the queue length.
4. The final ack is `ack{fileIdx: fileCount, next: 0}` (position past the last file; `fileCount` 0 for a
   text-only session). On it: send `done` (with digests if `accept.verify` was true), set state `done`, emit
   `onDone`. Failed files count as passed. If a reconnect happens in state `done`, `attach` sends `open` then
   `done` again (the receiver ignores a second `done`).
5. On `fileFailed` from the receiver: `too_large_for_sink` → emit `onFileFailed`, stop sending that file, continue
   with the next (the receiver has moved its position past it); `write_failed` → emit `onFileFailed`; the
   receiver follows it with `cancel{error}`, handled as rule 6.
6. On `cancel` from either side: stop, state `cancelled`. After `decline`, state `cancelled` and emit `onError(ProtocolError('declined'))`.

## 4. Receiver algorithm (`ReceiverEngine`)

```ts
export class ReceiverEngine {
  constructor(o: { ks: KeySchedule; clock: Clock; openSink: (f: ManifestFileEntry, path: string[]) => Promise<FileSink>; events: ReceiverEvents });
  attach(channel: Channel, ks?: KeySchedule): Promise<void>; // section 6
  accept(opts?: { verify?: boolean }): void; // user pressed Save and the sink layer is ready; verify -> accept.verify
  decline(): void;
  cancel(): void;
  readonly position: { fileIdx: number; next: number };
}
export interface ReceiverEvents {
  onManifest(m: ManifestAssembler): void;
  onText(body: string): void;
  onProgress(writtenBytes: number, totalBytes: number): void;
  onFileDone(fileIdx: number): void;
  onFileFailed(fileIdx: number, reason: string): void;
  onDone(digests?: { fileIdx: number; blake3: Uint8Array }[]): void;
  onError(e: Error): void;
}
```

State: `position = {fileIdx, next}` = the next chunk to write. It only advances after `FileSink.write` resolves.

For each DATA frame, in arrival order, processed strictly one at a time (a promise chain):

1. `decodeFrame`. Compare `(header.fileIdx, header.chunkIdx)` with `position` lexicographically.
   - Lower: drop silently. This is a resend under a new epoch of something already written. Do not decrypt.
   - Higher: `ProtocolError('gap')`. An ordered reliable channel cannot produce a gap, so this is a bug or an
     attack.
   - Equal: continue.
2. `openData`. Any error is fatal for the transfer.
3. `await sink.write(chunkIdx * frame.chunkPlaintext, plaintext)`. A rejection sends `fileFailed{write_failed}`
   then `cancel{error}`, emits `onFileFailed(i, 'write_failed')` and `onError(SinkError('write_failed'))`, and ends
   the session (disk full and similar).
4. Advance `position.next`. If the chunk was final: check bytes written equals `size` (else
   `ProtocolError('size_mismatch')`), `await sink.close()`, emit `onFileDone`, move `position` to the next file
   entry that has not failed.
5. Send `ack{fileIdx, next}` every `transfer.ackEveryChunks` written chunks, or `transfer.ackEveryMs` after the
   last ack if progress happened, and immediately when a file completes or fails.
6. When `position` passes the last file (every file written or failed), send the final ack
   `ack{fileIdx: fileCount, next: 0}`. A text-only session (`fileCount` 0) sends it as soon as the manifest is
   complete, without `accept`.

Sinks are opened lazily, when the first chunk of a file is about to be written. If `openSink` rejects with
`SinkError('too_large_for_sink')`, send `fileFailed{too_large_for_sink}`, emit `onFileFailed`, and move `position`
past the file; any other rejection is handled as a write failure (rule 3).

On `fileFailed` from the sender: `await sink.abort()` for that file (if it was opened), emit `onFileFailed`, move
`position` past it and ack. Frames for that file that arrive later are lower than `position` and are dropped by
rule 1. If `abort()` rejects (a sink that cannot drop a file whose bytes were already written, such as a zip
entry already piped into the archive, sinks.md 7), that is fatal: handle it as a write failure (rule 3), i.e. send
`fileFailed{write_failed}` then `cancel{error}` and emit `onError` with the rejecting `SinkError` (code
`write_failed`). A zip entry aborted before any byte was written is simply dropped and the transfer continues.

On `cancel` from the sender, and on the receiver's own `cancel()`: `await sink.abort()` for the open file; on the
sender's cancel also emit `onError(ProtocolError('cancelled'))`.

Repeats after a reconnect are idempotent: a second `text` is ignored; a re-sent manifest must equal the one
already assembled (else `ProtocolError('bad_manifest')`) and does not emit `onManifest` again; a second `done` is
ignored.

A file counts as delivered only when rule 4 completed. Session `done` (emit `onDone`) is accepted only when
`position` is past the last file.

## 5. Flow control

The receiver acknowledges only written chunks, and the sender never has more than `accept.window`
(`transfer.windowChunks` = 256, about 16 MiB) chunks unacknowledged. The receiver therefore never holds more
than 256 undecrypted frames in memory, whatever the sink speed. The sender additionally respects the data
channel's own buffer via `bufferedAmount` and `onDrain`.

## 6. Reconnect and resume

The data channel survives ICE restarts and path changes (the SCTP association carries on). Resume is needed
only when the channel or peer connection closes and a new one is created with the same `KeySchedule`.

1. The app builds a new `Channel` and calls `attach` on both engines.
2. Both send `open` first.
3. If the sender has not received `accept` yet (state `offering`, or `idle` mid-manifest), it repeats the offer
   exactly as on the first attach: `text` if any, then every manifest page. The receiver discards a partial
   manifest assembler and assembles again; if it had already accepted (its `accept` may have been lost), it sends
   `accept` again once the manifest is complete. No `resume` is sent in this case.
4. Otherwise the sender increments `epoch` (never reused under these keys) and sends `resume{epoch}`. The
   receiver replies `position{fileIdx, next}`. The sender clears its in-flight queue, rechecks the current file
   with `stat()`, and continues from that position under the new epoch. If the sender is `done`, it sends `done`
   again instead (section 3 rule 4).

If the handshake has to be re-run (resume token expired), the app passes the new key schedule:
`attach(channel, newKs)` on both engines. Under new keys, `epoch` and both control `seq` counters restart at 0
(the signalling client's `SeqGuard` resets too). The receiver keeps its `position` and open sinks; the sender
keeps its files and continues from the receiver's position.

## 7. Connection policy (lives in `web/src/net/peer.ts`, not the engine)

1. ICE servers start as `[{ urls: 'stun:stun.cloudflare.com:3478' }]` only. No TURN.
2. After the answer is applied, start a `transfer.turnFallbackAfterMs` (2,500 ms) timer. If ICE is not
   `connected` or `completed` when it fires, or ICE reports `failed` earlier, send `needRelay`.
3. On sending or receiving `needRelay`, each side calls `POST /api/turn` once, then
   `pc.setConfiguration({ iceServers })` with the returned list (minus any URL on port 53). The sender calls
   `pc.restartIce()` and sends a new offer.
4. Mid-transfer `disconnected` for more than 5 s: sender calls `restartIce()`. `failed` after a restart: the
   sender builds a new peer connection and data channel and the engines resume (section 6).
5. The UI tag reads the selected candidate pair from `getStats()`: `relay` candidate type means "Relayed",
   anything else "Direct". Debounced by 2 s.

## 8. Invariants (property tests enforce these)

- Bytes delivered to `FileSink.write` for a file, concatenated, equal the source bytes. Always.
- `FileSink.write` offsets are strictly increasing and contiguous from 0.
- No `(key, nonce)` pair is used twice by a sender, across any number of reconnects.
- A truncated, reordered, duplicated or spliced frame never results in `onFileDone` with wrong content.
- Receiver memory: never more than `windowChunks` frames buffered.
- A cancelled or failed file never reports done.
