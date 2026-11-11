import { describe, expect, it } from 'vitest';
import { WakeLockHolder } from './wakeLock';

function rig() {
  const log: string[] = [];
  let visible = 'visible';
  let cb: (() => void) | undefined;
  const host = {
    request: () => {
      log.push('request');
      return Promise.resolve({
        release: () => {
          log.push('release');
          return Promise.resolve();
        },
      });
    },
  };
  const doc = {
    get visibilityState() {
      return visible;
    },
    addEventListener: (_: 'visibilitychange', f: () => void) => (cb = f),
    removeEventListener: () => (cb = undefined),
  };
  return { log, host, doc, show: (v: string) => ((visible = v), cb?.()) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('WakeLockHolder', () => {
  it('requests, re-requests on visible, releases', async () => {
    const r = rig();
    const w = new WakeLockHolder(r.host, r.doc);
    w.acquire();
    await tick();
    r.show('hidden');
    await tick();
    r.show('visible');
    await tick();
    expect(r.log).toEqual(['request', 'request']);
    w.release();
    await tick();
    expect(r.log).toEqual(['request', 'request', 'release']);
    r.show('visible');
    await tick();
    expect(r.log.length).toBe(3); // no re-request after release
  });
  it('is silent without the API', () => {
    const w = new WakeLockHolder(undefined, rig().doc);
    w.acquire();
    w.release();
  });
});
