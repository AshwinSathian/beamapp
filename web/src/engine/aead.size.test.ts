import { describe, expect, it } from 'vitest';
import { openData, sealData } from './aead';
import { ProtocolError } from './errors';

describe('openData fileSize validation', () => {
  it('maps non-safe or NaN sizes to ProtocolError', async () => {
    const key = new Uint8Array(32).fill(12);
    const fileId = new Uint8Array(16);
    const frame = await sealData({
      fileKey: key,
      fileId,
      fileIdx: 0,
      epoch: 0,
      chunkIdx: 0,
      fileSize: 1,
      plaintext: new Uint8Array(1),
    });
    for (const fileSize of [NaN, -1, 1.5, Number.MAX_SAFE_INTEGER + 2]) {
      const e = await openData({ fileKey: key, fileId, fileSize, frame }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ProtocolError);
    }
  });
});
