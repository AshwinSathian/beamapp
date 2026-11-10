import { describe, expect, it } from 'vitest';
import { sealCtrl } from './aead';

const msg = { t: 'ping' } as never;
describe('debug nonce-reuse assertion (crypto.md 10)', () => {
  it('throws on a repeated (key, nonce) without leaking secrets', async () => {
    const key = new Uint8Array(32).fill(7);
    await sealCtrl(key, 1, 5n, msg);
    const e = await sealCtrl(key, 1, 5n, msg).catch((x: unknown) => x as Error);
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).not.toMatch(/0707|BwcH|5/);
  });
  it('allows distinct nonces, and the same nonce under another key', async () => {
    const a = new Uint8Array(32).fill(1);
    const b = new Uint8Array(32).fill(2);
    await sealCtrl(a, 1, 0n, msg);
    await sealCtrl(a, 1, 1n, msg);
    await sealCtrl(a, 2, 0n, msg);
    await sealCtrl(b, 1, 0n, msg);
  });
  it('rejects keys that are not 32 bytes', async () => {
    await expect(sealCtrl(new Uint8Array(16), 1, 0n, msg)).rejects.toThrow(RangeError);
  });
});
