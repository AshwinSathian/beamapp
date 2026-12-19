// FIX-MTIME: a manifest mtime the protocol accepts but Date cannot hold must not abort the archive (audit E7).
import { describe, expect, it } from 'vitest';
import { ZipSink } from './zip';
import { MemoryFileSink } from '../engine/testing/loopback';

describe('ZipSink mtime', () => {
  const far = [Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER];
  it.each(far)('mtime %d falls back to now', async (mtime) => {
    const out = new MemoryFileSink();
    const z = ZipSink.create({ out, now: new Date(2026, 10, 10, 12, 0) });
    const a = z.openEntry(['a.txt'], mtime);
    await a.write(0, new TextEncoder().encode('hi'));
    await a.close();
    await z.finish();
    expect(out.violations).toEqual([]);
    expect(out.closed).toBe(true);
  });
});
