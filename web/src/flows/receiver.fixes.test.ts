// SCR-RECEIVER fix round 2 (Q68): K_link is wiped even when worker init rejects; a File System Access single-file
// destination opens once (createWritable would truncate the saved file).
import { describe, expect, it } from 'vitest';
import { FakeFileHandle } from '../sinks/testing/fakeFs';
import { ReceiverDeps, type ReceiverDepsEnv } from './receiver.deps';
import type { ReceiverEvent } from './receiver';

function env(over: Partial<ReceiverDepsEnv> & { init?: () => Promise<unknown> }) {
  const kLinks: Uint8Array[] = [];
  let sinks!: Parameters<ReceiverDepsEnv['newWorker']>[0];
  const e: ReceiverDepsEnv = {
    api: {
      claim: () => Promise.resolve({ receiverToken: 'T' }),
      turn: () => Promise.resolve({ iceServers: [], ttl: 1 }),
    },
    origin: 'http://x.test',
    build: 't',
    label: 'Chrome on Windows',
    slotId: 'CQkJCQkJCQkJCQkJCQkJCQ',
    kLink: () => {
      const k = new Uint8Array(16).fill(7);
      kLinks.push(k);
      return k;
    },
    history: { replaceState: () => undefined, pushState: () => undefined },
    newWorker: (s) => {
      sinks = s;
      return {
        rpc: {
          call: (m: string) =>
            m === 'init' ? (over.init?.() ?? Promise.resolve({ hello: 'h' })) : Promise.resolve(null),
          emit: () => undefined,
          on: () => undefined,
          close: () => undefined,
        } as never,
        terminate: () => undefined,
      };
    },
    newSignalling: () => {
      throw new Error('not reached');
    },
    newPeer: () => {
      throw new Error('not reached');
    },
    wakeLock: { acquire: () => undefined, release: () => undefined },
    caps: () => Promise.resolve({ fsa: true, swStream: false, inAppBrowser: false, ios: false }),
    sinks: {
      pickSaveFile: () => Promise.resolve(new FakeFileHandle('picked.bin')),
      pickDirectory: () => Promise.reject(new Error('no')),
      openStream: () => Promise.reject(new Error('no')),
      download: () => undefined,
      ios: false,
      now: () => new Date(),
    },
    zipInstead: () => false,
    ...over,
  };
  return { e, kLinks, sinks: () => sinks };
}

describe('ReceiverDeps fixes', () => {
  it('K_link is zero-filled when worker init rejects', async () => {
    const { e, kLinks } = env({ init: () => Promise.reject(new Error('init failed')) });
    const deps = new ReceiverDeps(e);
    const events: ReceiverEvent[] = [];
    await deps.run({ type: 'claim' } as never, (ev) => events.push(ev));
    const before = kLinks.length;
    await expect(deps.run({ type: 'connectSignalling' } as never, (ev) => events.push(ev))).rejects.toThrow(
      'init failed',
    );
    // the claim took a copy and handed it to the Run; connect must have wiped that very copy
    expect(kLinks.length).toBe(before);
    for (const k of kLinks) expect([...k].every((b) => b === 0)).toBe(true);
  });

  it('fsa-file: the destination opens once; a second sinkOpen is refused', async () => {
    const { e, sinks } = env({});
    const deps = new ReceiverDeps(e);
    await deps.run({ type: 'claim' } as never, () => undefined);
    await deps.run({ type: 'pickDestination', sink: 'fsa-file' } as never, () => undefined);
    const open = (i: number) => sinks().sinkOpen({ fileIdx: i, segments: ['a'], size: 1 });
    await open(0);
    await expect(open(1)).rejects.toMatchObject({ code: 'write_failed' });
  });
});
