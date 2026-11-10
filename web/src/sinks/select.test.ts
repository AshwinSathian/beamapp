// Contract tests for select.ts (SINK-SELECT). Rules: sinks.md 1 and the select.ts header.
import { FakeClock } from '../engine/testing/loopback';
import { describe, expect, it } from 'vitest';
import { blobCap, chooseSink, detectCapabilities, type ManifestShape, type SinkCapabilities } from './select';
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
const many: ManifestShape = { fileCount: 3, hasDirs: false, totalBytes: 30, maxFileBytes: 10 };
const withDirs: ManifestShape = { fileCount: 1, hasDirs: true, totalBytes: 10, maxFileBytes: 10 };

describe('blobCap', () => {
  it('uses params', () => {
    expect(blobCap(true)).toBe(P.sink.blobMaxBytesIOS);
    expect(blobCap(false)).toBe(P.sink.blobMaxBytesDesktop);
  });
});

describe('chooseSink', () => {
  const D = P.sink.blobMaxBytesDesktop;
  const I = P.sink.blobMaxBytesIOS;
  it.each<[string, Partial<SinkCapabilities>, ManifestShape, string, string | undefined]>([
    [
      'in-app wins over everything',
      { inAppBrowser: true, fsa: true, swStream: true },
      one(1),
      'refuse',
      'in_app_browser',
    ],
    ['fsa + one file', { fsa: true, swStream: true }, one(1), 'fsa-file', undefined],
    ['fsa + many files', { fsa: true }, many, 'fsa-dir', undefined],
    ['fsa + one file in a folder', { fsa: true }, withDirs, 'fsa-dir', undefined],
    ['sw + one file', { swStream: true }, one(10 * D), 'sw-stream', undefined],
    ['sw + many files', { swStream: true }, many, 'sw-zip', undefined],
    ['sw + one file with dirs', { swStream: true }, withDirs, 'sw-zip', undefined],
    ['blob desktop at cap', {}, one(D), 'blob', undefined],
    ['blob desktop over cap', {}, one(D + 1), 'refuse', 'too_large_for_browser'],
    ['blob iOS at cap', { ios: true }, one(I), 'blob', undefined],
    ['blob iOS over cap', { ios: true }, one(I + 1), 'refuse', 'too_large_for_browser'],
    ['no fsa/sw + many files', {}, many, 'refuse', 'too_large_for_browser'],
    ['zero-byte single file without fsa/sw', {}, one(0), 'blob', undefined],
  ])('%s', (_n, c, m, kind, reason) => {
    const r = chooseSink(caps(c), m);
    expect(r.kind).toBe(kind);
    expect(r.reason).toBe(reason);
  });
});

describe('detectCapabilities', () => {
  const env = (p: Partial<Env>): Env => ({
    ios: false,
    android: false,
    mobile: false,
    inAppBrowser: false,
    inAppName: null,
    webrtc: true,
    fsa: true,
    serviceWorker: true,
    wakeLock: true,
    share: false,
    ...p,
  });
  it('copies fsa, inAppBrowser, ios from env; swStream needs controller and a pong', async () => {
    expect(
      await detectCapabilities({
        env: env({ ios: true, fsa: false }),
        hasController: true,
        pingWorker: async () => true,
      }),
    ).toEqual({ fsa: false, swStream: true, inAppBrowser: false, ios: true });
  });
  it('no controller -> swStream false without pinging', async () => {
    let pinged = false;
    const c = await detectCapabilities({
      env: env({}),
      hasController: false,
      pingWorker: async () => (pinged = true),
    });
    expect(c.swStream).toBe(false);
    expect(pinged).toBe(false);
  });
  it('ping rejection -> false', async () => {
    const c = await detectCapabilities({
      env: env({}),
      hasController: true,
      pingWorker: () => Promise.reject(new Error('x')),
    });
    expect(c.swStream).toBe(false);
  });
  it('ping slower than the timeout -> false (fake clock, no wall time)', async () => {
    const clock = new FakeClock();
    const pending = detectCapabilities({
      env: env({}),
      hasController: true,
      pingWorker: () => new Promise<boolean>(() => undefined),
      timeoutMs: 1000,
      clock,
    });
    await Promise.resolve();
    clock.advance(1000);
    expect((await pending).swStream).toBe(false);
  });
});
