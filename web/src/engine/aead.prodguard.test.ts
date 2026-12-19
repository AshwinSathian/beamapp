// FIX-NONCE-GUARD: production builds refuse a repeated (key, nonce) too (audit E5; crypto.md 10 had DEV only).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sealCtrl, sealData } from './aead';
import { P } from './params';

const CHUNK = P.frame.chunkPlaintext;
const data = (key: Uint8Array, epoch: number, chunkIdx: number) =>
  sealData({
    fileKey: key,
    fileId: new Uint8Array(16),
    fileIdx: 0,
    epoch,
    chunkIdx,
    fileSize: 8 * CHUNK,
    plaintext: new Uint8Array(CHUNK),
  });

describe('nonce guard with DEV off', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('data: a repeated or earlier chunk under one key throws; a higher epoch may restart at chunk 0', async () => {
    vi.stubEnv('DEV', false);
    const key = new Uint8Array(32).fill(21);
    await data(key, 1, 0);
    await data(key, 1, 1);
    await expect(data(key, 1, 1)).rejects.toThrow(/nonce reuse/);
    await expect(data(key, 1, 0)).rejects.toThrow(/nonce reuse/);
    await data(key, 2, 0); // resume: new epoch, cursor back at an earlier chunk
    await expect(data(key, 1, 5)).rejects.toThrow(/nonce reuse/);
  });

  it('control: a repeated seq throws', async () => {
    vi.stubEnv('DEV', false);
    const key = new Uint8Array(32).fill(22);
    await sealCtrl(key, 1, 3n, { t: 'ping' } as never);
    await expect(sealCtrl(key, 1, 3n, { t: 'ping' } as never)).rejects.toThrow(/nonce reuse/);
  });
});
