const ni = (): never => {
  throw new Error('not implemented: ENG-HANDSHAKE');
};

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

/** P-256 ECDH key pair; privateKey is non-extractable; publicRaw is the 65-byte uncompressed point. */
export function generateEphemeral(): Promise<{ privateKey: CryptoKey; publicRaw: Uint8Array }> {
  return ni();
}
/** HandshakeError('bad_public_key') on a wrong length or a point not on the curve. */
export function importPeerPublic(raw: Uint8Array): Promise<CryptoKey> {
  return ni();
}
/** 32-byte shared secret (x-coordinate). */
export function ecdh(privateKey: CryptoKey, peerPublicRaw: Uint8Array): Promise<Uint8Array> {
  return ni();
}
export function transcriptHash(slotId: Uint8Array, pkS: Uint8Array, pkR: Uint8Array): Promise<Uint8Array> {
  return ni();
}
export function deriveKeySchedule(i: {
  kLink: Uint8Array;
  slotId: Uint8Array;
  pkS: Uint8Array;
  pkR: Uint8Array;
  ikm: Uint8Array;
}): Promise<KeySchedule> {
  return ni();
}
export function confirmTag(ks: KeySchedule, role: Role): Promise<Uint8Array> {
  return ni();
}
/** Constant-time check of the peer's confirm tag. False on mismatch or wrong length. */
export function verifyConfirm(ks: KeySchedule, peerRole: Role, tag: Uint8Array): Promise<boolean> {
  return ni();
}
/** First five bytes of key('sas'). */
export function sasIndices(ks: KeySchedule): number[] {
  return ni();
}
/** sasIndices mapped through spec/emoji.json. */
export function sasEmoji(ks: KeySchedule): string[] {
  return ni();
}
