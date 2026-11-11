import { describe, expect, it } from 'vitest';
import { createBLAKE3 } from 'hash-wasm';
import { b64uEncode } from '../engine/bytes';
import { readBackMatches } from './readback';
import type { FsaFileHandleLike } from './fsa';

const handle = (bytes: Uint8Array): FsaFileHandleLike => ({
  kind: 'file',
  name: 'x',
  createWritable: () => Promise.reject(new Error('unused')),
  getFile: () => Promise.resolve(new Blob([bytes as BlobPart])),
});
const digest = async (b: Uint8Array) => {
  const h = await createBLAKE3();
  h.init();
  h.update(b);
  return b64uEncode(h.digest('binary'));
};

describe('readBackMatches', () => {
  const bytes = new Uint8Array(5 * 1024 * 1024 + 17).map((_, i) => (i * 31) & 255); // spans two slices
  it('matches the digest of the saved bytes', async () => {
    expect(await readBackMatches(handle(bytes), await digest(bytes))).toBe(true);
  });
  it('does not match a changed byte, a wrong digest or a bad digest', async () => {
    const d = await digest(bytes);
    const bad = bytes.slice();
    bad[0] = (bad[0] ?? 0) ^ 1;
    expect(await readBackMatches(handle(bad), d)).toBe(false);
    expect(await readBackMatches(handle(bytes), await digest(bad))).toBe(false);
    expect(await readBackMatches(handle(bytes), '!!')).toBe(false);
  });
});
