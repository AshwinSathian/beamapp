// FIX-SIG-RECOVERY (audit N6): a sender still waiting for its receiver is not "lost" when a signalling rejoin
// reports no peer; the loss window starts only after a receiver has been present.
import { beforeAll, describe, expect, it } from 'vitest';
import { b64uEncode } from '../engine/bytes';
import type { SenderDepsEnv, SenderRpc, SigLike, PeerLike } from './sender.deps';

beforeAll(() => {
  (globalThis as unknown as { $state: <T>(x: T) => T }).$state = (x) => x;
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function rig() {
  let onPeer: (b: boolean) => void = () => undefined;
  const rpc: SenderRpc = {
    call: ((m: string) => Promise.resolve(m === 'init' ? { hello: 'HELLO' } : null)) as SenderRpc['call'],
    emit: (() => undefined) as SenderRpc['emit'],
    on: (() => undefined) as SenderRpc['on'],
    close: () => undefined,
  };
  const sig: SigLike = {
    connect: () => Promise.resolve({ peerPresent: false }),
    send: () => undefined,
    onMessage: () => undefined,
    onPeer: (cb) => (onPeer = cb),
    onClosed: () => undefined,
    markActive: () => undefined,
    bye: () => undefined,
  };
  const peer = {} as PeerLike;
  const env: SenderDepsEnv = {
    api: {
      createSlot: () =>
        Promise.resolve({
          slotId: b64uEncode(new Uint8Array(16).fill(7)),
          senderToken: 'TOKEN',
          expiresAt: '2026-11-11T12:15:00Z',
        }),
      turn: () => Promise.resolve({ iceServers: [], ttl: 1 }),
    },
    origin: 'https://beam.example',
    build: 'test',
    label: 'Firefox on Linux',
    webrtc: true,
    newWorker: () => ({ rpc, terminate: () => undefined }),
    newSignalling: () => sig,
    newPeer: () => peer,
    wakeLock: { acquire: () => undefined, release: () => undefined },
    randomBytes: (n) => new Uint8Array(n).fill(9),
    selection: () => ({ files: [], paths: [], dirs: [] }),
    graceMs: 50,
    lostMs: 20,
  };
  return { env, peerPresent: (b: boolean) => onPeer(b) };
}

describe('sender waiting for a receiver', () => {
  it('a rejoin with no receiver yet does not start the loss timer; a receiver that came and went does', async () => {
    const { SenderFlow } = await import('./sender.svelte');
    const { SenderDeps } = await import('./sender.deps');
    const r = rig();
    const flow = new SenderFlow(new SenderDeps(r.env));
    flow.dispatch({ type: 'pick', items: [{ path: 'a.txt', kind: 'file', size: 5 }] });
    flow.dispatch({ type: 'share' });
    await wait(5);
    expect(flow.state.phase).toBe('sharing');
    r.peerPresent(false); // signalling rejoined; the receiver has not opened the link yet
    await wait(60);
    expect(flow.state.phase).toBe('sharing');
    r.peerPresent(true);
    r.peerPresent(false);
    await wait(60);
    expect(flow.state.error).toBe('peer_left');
  });
});
