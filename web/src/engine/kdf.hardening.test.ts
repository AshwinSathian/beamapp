// ENG-KDF hardening: crypto.md 6, fileId is 16 bytes.
import { describe, expect, it } from 'vitest';
import { deriveFileKey } from './kdf';

describe('deriveFileKey hardening', () => {
  it.each([0, 15, 17])('rejects fileId length %d', (n) => {
    expect(() => deriveFileKey(new Uint8Array(32), new Uint8Array(n))).toThrow(RangeError);
  });
});
