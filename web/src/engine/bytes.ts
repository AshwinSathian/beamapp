const ni = (): never => {
  throw new Error('not implemented: ENG-BYTES');
};

export function concat(...parts: Uint8Array[]): Uint8Array {
  return ni();
}
/** Throws RangeError outside 0..2^32-1 or for non-integers. */
export function u32be(n: number): Uint8Array {
  return ni();
}
/** Throws RangeError outside 0..2^64-1; numbers must be safe integers. */
export function u64be(n: bigint | number): Uint8Array {
  return ni();
}
export function readU32be(b: Uint8Array, off: number): number {
  return ni();
}
export function readU64be(b: Uint8Array, off: number): bigint {
  return ni();
}
export function utf8(s: string): Uint8Array {
  return ni();
}
/** base64url without padding. */
export function b64uEncode(b: Uint8Array): string {
  return ni();
}
/** Throws ProtocolError('bad_base64') on characters outside the alphabet, padding, or an impossible length. */
export function b64uDecode(s: string): Uint8Array {
  return ni();
}
/** Constant time for equal lengths; false when lengths differ. */
export function ctEqual(a: Uint8Array, b: Uint8Array): boolean {
  return ni();
}
export function randomBytes(n: number): Uint8Array {
  return ni();
}
