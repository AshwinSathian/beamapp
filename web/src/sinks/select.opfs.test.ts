// SINK-OPFS-SEL: opfs-file in chooseSink, opfsFits and the opfs capability (sinks.md 1, 1b).
import { describe, expect, it } from 'vitest';
import {
  chooseSink,
  detectCapabilities,
  opfsFits,
  type ManifestShape,
  type SinkCapabilities,
} from './select';
import { P } from '../engine/params';
import type { Env } from '../app/env';

const caps = (p: Partial<SinkCapabilities>): SinkCapabilities => ({
  fsa: false,
  swStream: false,
  inAppBrowser: false,
  ios: false,
  ...p,
});
const one = (bytes: number): ManifestShape => ({
  fileCount: 1,
  hasDirs: false,
  totalBytes: bytes,
  maxFileBytes: bytes,
});
const MIN = P.sink.opfsMinBytes;

describe('chooseSink with opfs', () => {
  it.each<[string, Partial<SinkCapabilities>, ManifestShape, string]>([
    ['at threshold', { opfs: true, swStream: true }, one(MIN), 'opfs-file'],
    ['below threshold keeps sw-stream', { opfs: true, swStream: true }, one(MIN - 1), 'sw-stream'],
    ['opfs off keeps sw-stream', { opfs: false, swStream: true }, one(MIN), 'sw-stream'],
    ['fsa wins', { fsa: true, opfs: true, swStream: true }, one(MIN), 'fsa-file'],
    [
      'several files keep sw-zip',
      { opfs: true, swStream: true },
      { fileCount: 3, hasDirs: false, totalBytes: 3 * MIN, maxFileBytes: MIN },
      'sw-zip',
    ],
    [
      'one file in a folder keeps sw-zip',
      { opfs: true, swStream: true },
      { ...one(MIN), hasDirs: true },
      'sw-zip',
    ],
    ['in-app browser refuses', { opfs: true, swStream: true, inAppBrowser: true }, one(MIN), 'refuse'],
    ['opfs without a service worker', { opfs: true }, one(10 * P.sink.blobMaxBytesDesktop), 'opfs-file'],
  ])('%s', (_n, c, m, kind) => {
    expect(chooseSink(caps(c), m).kind).toBe(kind);
  });
});

describe('opfsFits', () => {
  const R = P.sink.opfsReserveBytes;
  it('needs size plus reserve', () => {
    expect(opfsFits({ quota: 1000 + R, usage: 0 }, 1000)).toBe(true);
    expect(opfsFits({ quota: 1000 + R, usage: 1 }, 1000)).toBe(false);
  });
  it('unknown quota or usage means no', () => {
    expect(opfsFits(undefined, 1)).toBe(false);
    expect(opfsFits({ quota: 1e12 }, 1)).toBe(false);
    expect(opfsFits({ usage: 0 }, 1)).toBe(false);
  });
});

const env = (p: Partial<Env> = {}): Env => ({
  ios: false,
  android: false,
  mobile: false,
  inAppBrowser: false,
  inAppName: null,
  webrtc: true,
  fsa: false,
  serviceWorker: true,
  wakeLock: false,
  share: false,
  ...p,
});
const base = { hasController: true, pingWorker: () => Promise.resolve(true) };

describe('detectCapabilities opfs', () => {
  it('false unless enabled', async () => {
    const c = await detectCapabilities({ ...base, env: env(), probeOpfs: () => Promise.resolve(true) });
    expect(c.opfs).toBeFalsy();
  });
  it('true when enabled and the probe passes', async () => {
    const c = await detectCapabilities({
      ...base,
      env: env(),
      opfsEnabled: true,
      probeOpfs: () => Promise.resolve(true),
    });
    expect(c.opfs).toBe(true);
  });
  it.each([
    ['probe false', () => Promise.resolve(false)],
    ['probe rejects (private window)', () => Promise.reject(new Error('UnknownError'))],
  ])('%s -> false', async (_n, probeOpfs) => {
    const c = await detectCapabilities({ ...base, env: env(), opfsEnabled: true, probeOpfs });
    expect(c.opfs).toBeFalsy();
  });
  it('never probes in an in-app browser or with fsa', async () => {
    let calls = 0;
    const probeOpfs = () => {
      calls++;
      return Promise.resolve(true);
    };
    await detectCapabilities({ ...base, env: env({ inAppBrowser: true }), opfsEnabled: true, probeOpfs });
    await detectCapabilities({ ...base, env: env({ fsa: true }), opfsEnabled: true, probeOpfs });
    expect(calls).toBe(0);
  });
});
