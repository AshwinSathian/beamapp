// ENG-BYTES. Vectors: testdata/vectors/bytes.json.
import { describe, expect, it } from 'vitest';
import {
  b64uDecode,
  b64uEncode,
  concat,
  ctEqual,
  randomBytes,
  readU32be,
  readU64be,
  u32be,
  u64be,
  utf8,
} from './bytes';
import { ProtocolError } from './errors';
import { hex, toHex, vec } from './testing/vectors';

const v = vec('bytes');

describe('u32be / readU32be', () => {
  it.each(v.u32be as { n: number; hex: string }[])('$n', ({ n, hex: h }) => {
    expect(toHex(u32be(n))).toBe(h);
    expect(readU32be(hex('ff' + h), 1)).toBe(n);
  });
  it.each(v.u32beRangeErrors as number[])('rejects %s', (n) => {
    expect(() => u32be(n)).toThrow(RangeError);
  });
});

describe('u64be / readU64be', () => {
  it.each(v.u64be as { n: string; hex: string }[])('$n', ({ n, hex: h }) => {
    expect(toHex(u64be(BigInt(n)))).toBe(h);
    expect(readU64be(hex('00' + h), 1)).toBe(BigInt(n));
  });
  it('accepts safe-integer numbers', () => {
    expect(toHex(u64be(Number.MAX_SAFE_INTEGER))).toBe('001fffffffffffff');
  });
  it('rejects unsafe numbers and out-of-range bigints', () => {
    expect(() => u64be(2 ** 53)).toThrow(RangeError);
    expect(() => u64be(1.5)).toThrow(RangeError);
    for (const n of v.u64beRangeErrors as string[]) expect(() => u64be(BigInt(n))).toThrow(RangeError);
  });
});

describe('base64url', () => {
  it.each(v.b64u as { hex: string; b64u: string }[])('$b64u', ({ hex: h, b64u }) => {
    expect(b64uEncode(hex(h))).toBe(b64u);
    expect(toHex(b64uDecode(b64u))).toBe(h);
  });
  it.each(v.b64uInvalid as string[])('rejects %j', (s) => {
    let err: unknown;
    try {
      b64uDecode(s);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ProtocolError);
    expect((err as ProtocolError).code).toBe('bad_base64');
  });
});

describe('misc', () => {
  it('concat and utf8', () => {
    expect(toHex(concat(new Uint8Array([1]), new Uint8Array(), new Uint8Array([2, 3])))).toBe('010203');
    expect(toHex(utf8('é👋'))).toBe('c3a9f09f918b');
  });
  it('ctEqual', () => {
    expect(ctEqual(hex('0102'), hex('0102'))).toBe(true);
    expect(ctEqual(hex('0102'), hex('0103'))).toBe(false);
    expect(ctEqual(hex('0102'), hex('010200'))).toBe(false);
    expect(ctEqual(new Uint8Array(), new Uint8Array())).toBe(true);
  });
  it('randomBytes', () => {
    const a = randomBytes(32);
    expect(a).toHaveLength(32);
    expect(toHex(a)).not.toBe(toHex(randomBytes(32)));
  });
});
