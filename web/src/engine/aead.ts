import { b64uDecode, b64uEncode, concat, readU64be, u32be, u64be, utf8 } from './bytes';
import { ProtocolError } from './errors';
import { decodeFrame, encodeHeader, FrameType, type FrameHeader } from './frames';
import {
  parseCtrl,
  parsePlainSig,
  parseSealedSig,
  type CtrlMessage,
  type PlainSigMessage,
  type SealedSigMessage,
} from './messages';
import { P } from './params';

const { chunkPlaintext: CHUNK, tagLen: TAG } = P.frame;

export type DirTag = 1 | 2;

// crypto.md 10 / engine.md 1: CryptoKeys cached per key array identity (never an encoding of the key bytes).
// Key arrays must be treated as immutable once passed in. Call clearAeadKeyCache() whenever a key schedule is
// replaced or the session ends (worker/session tasks, see docs/open-questions.md Q13).
let keyCache = new WeakMap<Uint8Array, CryptoKey>();
export function clearAeadKeyCache(): void {
  keyCache = new WeakMap();
}
const checkKey = (raw: Uint8Array): void => {
  if (raw.length !== 32) throw new RangeError('AES-256 key must be 32 bytes');
};
async function aesKey(raw: Uint8Array): Promise<CryptoKey> {
  checkKey(raw);
  let k = keyCache.get(raw);
  if (!k) {
    k = await crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
    keyCache.set(raw, k);
  }
  return k;
}
// crypto.md 10: debug-only per-key nonce set. import.meta.env.DEV is false in production builds (tree-shaken).
// Keyed by the raw key array identity (survives clearAeadKeyCache and cold imports); the same bytes in two
// arrays are not linked. Message carries no secrets.
const usedNonces = new WeakMap<Uint8Array, Set<string>>();
function assertFreshNonce(key: Uint8Array, iv: Uint8Array): void {
  const id = b64uEncode(iv);
  let seen = usedNonces.get(key);
  if (!seen) usedNonces.set(key, (seen = new Set()));
  if (seen.has(id)) throw new Error('AES-GCM nonce reuse under one key');
  seen.add(id);
}
// Production builds keep a guard too (audit E5), in O(1) memory per key: each nonce must be greater, as 12
// big-endian bytes, than the last one sealed under that key. Data nonces are u32be(epoch) || u64be(idx): chunks
// go out in order within an epoch and a resume raises the epoch (crypto.md 6). Control and signalling nonces are
// u32be(dirTag) || u64be(seq) with seq taken synchronously and never reused. So only a repeat or a second sealer
// on one key trips it. Data keys get it in debug builds as well; tests that seal control frames out of order on
// purpose run in debug builds, where the exact set is the check.
const lastNonce = new WeakMap<Uint8Array, Uint8Array>();
function assertIncreasingNonce(key: Uint8Array, iv: Uint8Array): void {
  const prev = lastNonce.get(key);
  if (prev) {
    let i = 0;
    while (i < iv.length && iv[i] === prev[i]) i++;
    if (i === iv.length || (iv[i] ?? 0) < (prev[i] ?? 0))
      throw new Error('AES-GCM nonce reuse under one key');
  }
  lastNonce.set(key, iv.slice());
}
const gcmSeal = async (key: Uint8Array, iv: Uint8Array, aad: Uint8Array, pt: Uint8Array, data = false) => {
  // Synchronous before any await so concurrent seals cannot slip past the check.
  checkKey(key);
  if (data || !import.meta.env.DEV) assertIncreasingNonce(key, iv);
  if (import.meta.env.DEV) assertFreshNonce(key, iv);
  const k = await aesKey(key);
  return new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource, tagLength: TAG * 8 },
      k,
      pt as BufferSource,
    ),
  );
};
async function gcmOpen(
  key: Uint8Array,
  iv: Uint8Array,
  aad: Uint8Array,
  ct: Uint8Array,
): Promise<Uint8Array> {
  const k = await aesKey(key); // outside the try: a bad key is a local error, not tampering
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource, tagLength: TAG * 8 },
        k,
        ct as BufferSource,
      ),
    );
  } catch {
    throw new ProtocolError('auth_failed'); // WebCrypto verifies the tag in constant time
  }
}

// encodeHeader (frames.ts) validates every header field, so it is the single range check.
const header = encodeHeader;

const AAD_DATA = utf8('beam/v1/data');
const AAD_CTRL = utf8('beam/v1/ctrl');
const AAD_SIG = utf8('beam/v1/sig');

/** max(1, ceil(fileSize / frame.chunkPlaintext)). */
export function totalChunks(fileSize: number): number {
  return Math.max(1, Math.ceil(fileSize / CHUNK));
}
export function dataNonce(epoch: number, chunkIdx: bigint | number): Uint8Array {
  return concat(u32be(epoch), u64be(chunkIdx));
}
export function seqNonce(dirTag: DirTag, seq: bigint): Uint8Array {
  return concat(u32be(dirTag), u64be(seq));
}
export function dataAad(
  headerBytes: Uint8Array,
  fileId: Uint8Array,
  totalChunks: number,
  fileSize: number,
): Uint8Array {
  return concat(AAD_DATA, headerBytes, fileId, u64be(totalChunks), u64be(fileSize));
}

const expectedLen = (idx: number, total: number, size: number) =>
  idx < total - 1 ? CHUNK : size - idx * CHUNK;

export interface DataSealInput {
  fileKey: Uint8Array;
  fileId: Uint8Array;
  fileIdx: number;
  epoch: number;
  chunkIdx: number;
  fileSize: number;
  plaintext: Uint8Array;
}
/** Returns the whole frame (header || ciphertext || tag). isFinal is set when chunkIdx == totalChunks - 1. */
export async function sealData(i: DataSealInput): Promise<Uint8Array> {
  const total = totalChunks(i.fileSize);
  if (!Number.isSafeInteger(i.chunkIdx) || i.chunkIdx < 0 || i.chunkIdx >= total)
    throw new RangeError('chunkIdx outside [0, totalChunks)');
  if (i.plaintext.length !== expectedLen(i.chunkIdx, total, i.fileSize))
    throw new RangeError('plaintext length wrong for chunk');
  // Header first: the exact bytes sent are the AAD (crypto.md 6).
  const hdr = header({
    type: FrameType.DATA,
    isFinal: i.chunkIdx === total - 1,
    fileIdx: i.fileIdx,
    epoch: i.epoch,
    chunkIdx: BigInt(i.chunkIdx),
    ctLen: i.plaintext.length + TAG,
  });
  const ct = await gcmSeal(
    i.fileKey,
    dataNonce(i.epoch, i.chunkIdx),
    dataAad(hdr, i.fileId, total, i.fileSize),
    i.plaintext,
    true,
  );
  return concat(hdr, ct);
}

export interface DataOpenInput {
  fileKey: Uint8Array;
  fileId: Uint8Array;
  fileSize: number;
  frame: Uint8Array;
}
/**
 * ProtocolError('auth_failed') on tag failure; ('bad_final') if isFinal != (chunkIdx == totalChunks-1);
 * ('bad_chunk') if chunkIdx >= totalChunks or the plaintext length is wrong for that index.
 */
export async function openData(i: DataOpenInput): Promise<{ header: FrameHeader; plaintext: Uint8Array }> {
  const { header: h, headerBytes, ct } = decodeFrame(i.frame);
  if (h.type !== FrameType.DATA) throw new ProtocolError('bad_type');
  // engine.md 3 names no code for an invalid size; bad_chunk (docs/open-questions.md Q12).
  if (!Number.isSafeInteger(i.fileSize) || i.fileSize < 0) throw new ProtocolError('bad_chunk');
  const total = totalChunks(i.fileSize);
  if (h.chunkIdx >= BigInt(total)) throw new ProtocolError('bad_chunk');
  const idx = Number(h.chunkIdx);
  if (h.isFinal !== (idx === total - 1)) throw new ProtocolError('bad_final');
  const plaintext = await gcmOpen(
    i.fileKey,
    dataNonce(h.epoch, h.chunkIdx),
    dataAad(headerBytes, i.fileId, total, i.fileSize),
    ct,
  );
  if (plaintext.length !== expectedLen(idx, total, i.fileSize)) throw new ProtocolError('bad_chunk');
  return { header: h, plaintext };
}

export async function sealCtrl(
  key: Uint8Array,
  dirTag: DirTag,
  seq: bigint,
  msg: CtrlMessage,
): Promise<Uint8Array> {
  const pt = utf8(JSON.stringify(msg));
  if (pt.length > P.frame.ctrlMaxPlaintext) throw new RangeError('control message too large');
  const hdr = header({
    type: FrameType.CTRL,
    isFinal: false,
    fileIdx: 0,
    epoch: 0,
    chunkIdx: seq,
    ctLen: pt.length + TAG,
  });
  return concat(hdr, await gcmSeal(key, seqNonce(dirTag, seq), concat(AAD_CTRL, hdr), pt));
}
/** ProtocolError('replay') if seq < minSeq. */
export async function openCtrl(
  key: Uint8Array,
  dirTag: DirTag,
  frame: Uint8Array,
  minSeq: bigint,
): Promise<{ seq: bigint; msg: CtrlMessage }> {
  const { header: h, headerBytes, ct } = decodeFrame(frame);
  if (h.type !== FrameType.CTRL) throw new ProtocolError('bad_type');
  if (h.chunkIdx < minSeq) throw new ProtocolError('replay');
  const pt = await gcmOpen(key, seqNonce(dirTag, h.chunkIdx), concat(AAD_CTRL, headerBytes), ct);
  return { seq: h.chunkIdx, msg: parseCtrl(parseJson(pt)) };
}

function parseJson(b: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(b));
  } catch {
    throw new ProtocolError('bad_message');
  }
}

export function encodePlainSig(msg: PlainSigMessage): string {
  return b64uEncode(concat(new Uint8Array([0]), utf8(JSON.stringify(msg))));
}
export async function sealSig(
  key: Uint8Array,
  slotId: Uint8Array,
  dirTag: DirTag,
  seq: bigint,
  msg: SealedSigMessage,
): Promise<string> {
  const aad = concat(AAD_SIG, slotId, u32be(dirTag), u64be(seq));
  const ct = await gcmSeal(key, seqNonce(dirTag, seq), aad, utf8(JSON.stringify(msg)));
  return b64uEncode(concat(new Uint8Array([1]), u64be(seq), ct));
}
/** ProtocolError('bad_kind') for a kind byte other than 0x00 or 0x01. */
export function decodeSig(
  d: string,
): { kind: 0; msg: PlainSigMessage } | { kind: 1; seq: bigint; ct: Uint8Array } {
  const b = b64uDecode(d);
  if (b[0] === 0) return { kind: 0, msg: parsePlainSig(parseJson(b.subarray(1))) };
  if (b[0] !== 1) throw new ProtocolError('bad_kind');
  if (b.length < 1 + 8 + TAG) throw new ProtocolError('bad_length');
  return { kind: 1, seq: readU64be(b, 1), ct: b.subarray(9) };
}
export async function openSig(
  key: Uint8Array,
  slotId: Uint8Array,
  dirTag: DirTag,
  seq: bigint,
  ct: Uint8Array,
): Promise<SealedSigMessage> {
  const aad = concat(AAD_SIG, slotId, u32be(dirTag), u64be(seq));
  return parseSealedSig(parseJson(await gcmOpen(key, seqNonce(dirTag, seq), aad, ct)));
}
