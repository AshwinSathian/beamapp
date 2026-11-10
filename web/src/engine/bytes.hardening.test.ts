// ENG-BYTES hardening: offsets and lengths must be safe integers >= 0.
import { describe, expect, it } from 'vitest';
import { randomBytes, readU32be, readU64be } from './bytes';

describe('bytes hardening', () => {
  const b = new Uint8Array(16);
  it.each([NaN, 1.7, -1, Infinity, 2 ** 53])('reads reject offset %s', (o) => {
    expect(() => readU32be(b, o)).toThrow(RangeError);
    expect(() => readU64be(b, o)).toThrow(RangeError);
  });
  it.each([NaN, 1.5, -1, Infinity, 2 ** 53])('randomBytes rejects %s', (n) => {
    expect(() => randomBytes(n)).toThrow(RangeError);
  });
  it('still reads and allocates', () => {
    expect(readU32be(b, 4)).toBe(0);
    expect(randomBytes(0).length).toBe(0);
  });
});
