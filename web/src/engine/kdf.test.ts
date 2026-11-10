// ENG-KDF. Vectors: testdata/vectors/handshake.json, files.json.
import { describe, expect, it } from 'vitest';
import { LABELS } from './handshake';
import { deriveFileKey, expandLabel, hkdfExtract, hmacSha256 } from './kdf';
import { hex, toHex, vec } from './testing/vectors';

const hs = vec('handshake');
const fv = vec('files');

describe('kdf', () => {
  it('hmacSha256 matches RFC 4231 test case 1', async () => {
    const out = await hmacSha256(new Uint8Array(20).fill(0x0b), new TextEncoder().encode('Hi There'));
    expect(toHex(out)).toBe('b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7');
  });
  it('hkdfExtract(K_link, IKM) = PRK', async () => {
    expect(toHex(await hkdfExtract(hex(hs.kLink), hex(hs.ikm)))).toBe(hs.prk);
  });
  it.each([...LABELS])('expandLabel %s', async (label) => {
    expect(toHex(await expandLabel(hex(hs.prk), label, hex(hs.th)))).toBe(hs.keys[label]);
  });
  it('deriveFileKey for every vector file', async () => {
    for (const f of fv.files) {
      expect(toHex(await deriveFileKey(hex(fv.dataKeyHex), hex(f.fileIdHex)))).toBe(f.fileKeyHex);
    }
  });
});
