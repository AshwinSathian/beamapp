import emoji from '../../../spec/emoji.json';
import { concat, ctEqual, utf8 } from './bytes';
import { HandshakeError } from './errors';
import { expandLabel, hkdfExtract, hmacSha256 } from './kdf';

export const LABELS = [
  'sig/s2r',
  'sig/r2s',
  'ctrl/s2r',
  'ctrl/r2s',
  'data/s2r',
  'conf/s',
  'conf/r',
  'commit',
  'sas',
] as const;
export type Label = (typeof LABELS)[number];
export type Role = 's' | 'r';
export interface KeySchedule {
  th: Uint8Array;
  prk: Uint8Array;
  keys: Record<Label, Uint8Array>;
}

// crypto.md 1: uncompressed P-256 point, 0x04 || X || Y.
const PUBLIC_KEY_LEN = 65;
const UNCOMPRESSED_TAG = 0x04;
const SLOT_ID_LEN = 16;

const EC = { name: 'ECDH', namedCurve: 'P-256' } as const;

/** P-256 ECDH key pair; privateKey is non-extractable; publicRaw is the 65-byte uncompressed point. */
export async function generateEphemeral(): Promise<{ privateKey: CryptoKey; publicRaw: Uint8Array }> {
  const kp = await crypto.subtle.generateKey(EC, false, ['deriveBits']);
  return {
    privateKey: kp.privateKey,
    publicRaw: new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey)),
  };
}
/** HandshakeError('bad_public_key') on a wrong length or a point not on the curve. */
export async function importPeerPublic(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== PUBLIC_KEY_LEN || raw[0] !== UNCOMPRESSED_TAG)
    throw new HandshakeError('bad_public_key');
  try {
    return await crypto.subtle.importKey('raw', raw as BufferSource, EC, false, []);
  } catch {
    throw new HandshakeError('bad_public_key');
  }
}
/** 32-byte shared secret (x-coordinate). */
export async function ecdh(privateKey: CryptoKey, peerPublicRaw: Uint8Array): Promise<Uint8Array> {
  const pub = await importPeerPublic(peerPublicRaw);
  try {
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, privateKey, 256));
  } catch {
    throw new HandshakeError('bad_public_key');
  }
}
export async function transcriptHash(
  slotId: Uint8Array,
  pkS: Uint8Array,
  pkR: Uint8Array,
): Promise<Uint8Array> {
  if (slotId.length !== SLOT_ID_LEN || pkS.length !== PUBLIC_KEY_LEN || pkR.length !== PUBLIC_KEY_LEN)
    throw new RangeError('transcriptHash: bad input length');
  return new Uint8Array(
    await crypto.subtle.digest('SHA-256', concat(utf8('beam/v1'), slotId, pkS, pkR) as BufferSource),
  );
}
export async function deriveKeySchedule(i: {
  kLink: Uint8Array;
  slotId: Uint8Array;
  pkS: Uint8Array;
  pkR: Uint8Array;
  ikm: Uint8Array;
}): Promise<KeySchedule> {
  const th = await transcriptHash(i.slotId, i.pkS, i.pkR);
  const prk = await hkdfExtract(i.kLink, i.ikm);
  const keys = {} as Record<Label, Uint8Array>;
  for (const l of LABELS) keys[l] = await expandLabel(prk, l, th);
  return { th, prk, keys };
}
export function confirmTag(ks: KeySchedule, role: Role): Promise<Uint8Array> {
  return hmacSha256(ks.keys[role === 's' ? 'conf/s' : 'conf/r'], ks.th);
}
/** Constant-time check of the peer's confirm tag. False on mismatch or wrong length. */
export async function verifyConfirm(ks: KeySchedule, peerRole: Role, tag: Uint8Array): Promise<boolean> {
  return ctEqual(await confirmTag(ks, peerRole), tag);
}
/** First five bytes of key('sas'). */
export function sasIndices(ks: KeySchedule): number[] {
  return Array.from(ks.keys['sas'].slice(0, 5));
}
/** sasIndices mapped through spec/emoji.json. */
export function sasEmoji(ks: KeySchedule): string[] {
  return sasIndices(ks).map((i) => {
    const e = emoji[i];
    if (e === undefined) throw new Error('sas index outside emoji table');
    return e;
  });
}
