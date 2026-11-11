// SINK-OPFS: capability probe (sinks.md 1b).
import { describe, expect, it } from 'vitest';
import { probeOpfs } from './opfs';
import { opfsRig } from './testing/opfsHarness';
import { FakePort } from './testing/fakePort';

describe('probeOpfs', () => {
  it('true when the round trip works and leaves no file behind', async () => {
    const r = opfsRig();
    expect(await probeOpfs(r.port, { timeoutMs: 1000 })).toBe(true);
    expect(r.dir.files.size).toBe(0);
  });
  it('false when the sync handle cannot be created (private window)', async () => {
    const r = opfsRig();
    r.dir.failCreateHandle = 'UnknownError';
    expect(await probeOpfs(r.port, { timeoutMs: 1000 })).toBe(false);
    expect(r.dir.files.size).toBe(0);
  });
  it('false when the write fails', async () => {
    const r = opfsRig();
    r.dir.quota = 0;
    expect(await probeOpfs(r.port, { timeoutMs: 1000 })).toBe(false);
  });
  it('false on timeout (worker never answers)', async () => {
    expect(await probeOpfs(new FakePort(), { timeoutMs: 5 })).toBe(false);
  });
});
