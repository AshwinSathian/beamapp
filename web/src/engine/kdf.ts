import type { Label } from './handshake';

const ni = (): never => {
  throw new Error('not implemented: ENG-KDF');
};

export function hmacSha256(key: Uint8Array, msg: Uint8Array): Promise<Uint8Array> {
  return ni();
}
/** HKDF-Extract: hmacSha256(salt, ikm). crypto.md 3. */
export function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Promise<Uint8Array> {
  return ni();
}
/** key(label) = HMAC-SHA256(prk, utf8("beam/v1/" + label) || th || 0x01). crypto.md 3. */
export function expandLabel(prk: Uint8Array, label: Label, th: Uint8Array): Promise<Uint8Array> {
  return ni();
}
/** HMAC-SHA256(dataKey, utf8("beam/v1/file") || fileId || 0x01). crypto.md 6. */
export function deriveFileKey(dataKey: Uint8Array, fileId: Uint8Array): Promise<Uint8Array> {
  return ni();
}
