import { ProtocolError } from './errors';

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** Throws RangeError outside 0..2^32-1 or for non-integers. */
export function u32be(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError('u32 out of range');
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
}

/** Throws RangeError outside 0..2^64-1; numbers must be safe integers. */
export function u64be(n: bigint | number): Uint8Array {
  if (typeof n === 'number') {
    if (!Number.isSafeInteger(n)) throw new RangeError('u64 number must be a safe integer');
    n = BigInt(n);
  }
  if (n < 0n || n > 0xffffffffffffffffn) throw new RangeError('u64 out of range');
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n);
  return out;
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

const checkOff = (off: number) => {
  if (!Number.isSafeInteger(off) || off < 0) throw new RangeError('offset must be a safe integer >= 0');
};

export function readU32be(b: Uint8Array, off: number): number {
  checkOff(off);
  return view(b).getUint32(off);
}

export function readU64be(b: Uint8Array, off: number): bigint {
  checkOff(off);
  return view(b).getBigUint64(off);
}

export function utf8(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

/** base64url without padding. */
export function b64uEncode(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Throws ProtocolError('bad_base64') on characters outside the alphabet, padding, or an impossible length. */
export function b64uDecode(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) throw new ProtocolError('bad_base64');
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Constant time for equal lengths; false when lengths differ. */
export function ctEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return d === 0;
}

export function randomBytes(n: number): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('n must be a safe integer >= 0');
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(out.subarray(i, Math.min(i + 65536, n)));
  return out;
}
