import { concat, utf8 } from './bytes';
import type { Label } from './handshake';

const ONE = new Uint8Array([1]);

export async function hmacSha256(key: Uint8Array, msg: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey(
    'raw',
    key as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, msg as BufferSource));
}
/** HKDF-Extract: hmacSha256(salt, ikm). crypto.md 3. */
export function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Promise<Uint8Array> {
  return hmacSha256(salt, ikm);
}
/** key(label) = HMAC-SHA256(prk, utf8("beam/v1/" + label) || th || 0x01). crypto.md 3. */
export function expandLabel(prk: Uint8Array, label: Label, th: Uint8Array): Promise<Uint8Array> {
  return hmacSha256(prk, concat(utf8('beam/v1/' + label), th, ONE));
}
/** HMAC-SHA256(dataKey, utf8("beam/v1/file") || fileId || 0x01). crypto.md 6. */
export function deriveFileKey(dataKey: Uint8Array, fileId: Uint8Array): Promise<Uint8Array> {
  if (fileId.length !== 16) throw new RangeError('fileId must be 16 bytes');
  return hmacSha256(dataKey, concat(utf8('beam/v1/file'), fileId, ONE));
}
