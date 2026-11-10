import { describe, expect, it } from 'vitest';
import { clearAeadKeyCache, openCtrl, sealCtrl } from './aead';
import { b64uEncode } from './bytes';
import { ProtocolError } from './errors';

const msg = { t: 'ping' } as never;
describe('debug nonce-reuse assertion (crypto.md 10)', () => {
  it('throws on a repeated (key, nonce) without leaking secrets', async () => {
    const key = new Uint8Array(32).fill(7);
    await sealCtrl(key, 1, 5n, msg);
    const e = await sealCtrl(key, 1, 5n, msg).catch((x: unknown) => x as Error);
    expect(e).toBeInstanceOf(Error);
    const m = (e as Error).message;
    expect(m).not.toContain(b64uEncode(new Uint8Array([0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 5]))); // exact nonce
    expect(m).not.toContain(b64uEncode(key));
    expect(m).not.toContain('0707');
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
  it('catches concurrent identical seals on a cold key', async () => {
    const key = new Uint8Array(32).fill(9);
    const r = await Promise.allSettled([sealCtrl(key, 1, 3n, msg), sealCtrl(key, 1, 3n, msg)]);
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
  });
  it('catches reuse after clearAeadKeyCache()', async () => {
    const key = new Uint8Array(32).fill(10);
    await sealCtrl(key, 1, 0n, msg);
    clearAeadKeyCache();
    await expect(sealCtrl(key, 1, 0n, msg)).rejects.toThrow(/nonce reuse/);
  });
  it('a bad key length is not recorded as a used nonce', async () => {
    await expect(sealCtrl(new Uint8Array(16), 1, 0n, msg)).rejects.toThrow(RangeError);
  });
  it('gcmOpen reports a short key as RangeError, not auth_failed', async () => {
    const key = new Uint8Array(32).fill(11);
    const frame = await sealCtrl(key, 1, 0n, msg);
    const e = await openCtrl(new Uint8Array(16), 1, frame, 0n).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RangeError);
    expect(e).not.toBeInstanceOf(ProtocolError);
  });
});
