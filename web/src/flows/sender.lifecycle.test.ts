// SenderDeps lifecycle races (SCR-SENDER fix round 2): a stop while init or createSlot is pending, and the
// post-done reconnect path (engine.md 6 rule 4: a dropped channel after the final ack must still be rebuilt).
import { beforeAll, describe, expect, it } from 'vitest';
import { encodePlainSig } from '../engine/aead';
import { b64uEncode } from '../engine/bytes';
import type { SealedSigMessage } from '../engine/messages';
import type { PeerLike, SenderDepsEnv, SenderRpc, SigLike } from './sender.deps';

beforeAll(() => {
  (globalThis as unknown as { $state: <T>(x: T) => T }).$state = (x) => x;
});

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const SLOT = b64uEncode(new Uint8Array(16).fill(7));
const sealed = b64uEncode(new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0, 0, ...new Uint8Array(16)]));
const hello = encodePlainSig({ type: 'hello', pk: b64uEncode(new Uint8Array(65)), proto: 1, build: 'x' });
const confirm = encodePlainSig({ type: 'confirm', tag: b64uEncode(new Uint8Array(32)) });

const fakeDc = () =>
  Object.assign(new EventTarget(), {
    readyState: 'open',
    bufferedAmount: 0,
    send: () => undefined,
    close() {
      this.readyState = 'closed';
      (this as unknown as EventTarget).dispatchEvent(new Event('close'));
    },
  }) as unknown as RTCDataChannel;

function rig(opts: { holdInit?: boolean; holdSlot?: boolean } = {}) {
  const calls: string[] = [];
  const handlers = new Map<string, ((p: never) => void)[]>();
  const fire = (e: string, p: unknown) => handlers.get(e)?.forEach((cb) => cb(p as never));
  let releaseInit: () => void = () => undefined;
  let releaseSlot: () => void = () => undefined;
  let next: SealedSigMessage = { type: 'peerInfo', label: 'Chrome on Android' };
  const rpc: SenderRpc = {
    call: ((m: string, p: unknown) => {
      calls.push(m);
      if (m === 'init')
        return opts.holdInit
          ? new Promise<{ hello: string }>((r) => (releaseInit = () => r({ hello: 'HELLO' })))
          : Promise.resolve({ hello: 'HELLO' });
      if (m === 'peerHello') return Promise.resolve({ confirm: 'CONFIRM' });
      if (m === 'peerConfirm') return Promise.resolve({ sas: ['a', 'b', 'c', 'd', 'e'] });
      if (m === 'sealSig')
        return Promise.resolve({ d: `SEALED:${(p as { msg: { type: string } }).msg.type}` });
      if (m === 'openSig') return Promise.resolve({ msg: next });
      return Promise.resolve(null);
    }) as SenderRpc['call'],
    emit: (() => undefined) as SenderRpc['emit'],
    on: ((e: string, cb: (p: never) => void) =>
      handlers.set(e, [...(handlers.get(e) ?? []), cb])) as SenderRpc['on'],
    close: () => undefined,
  };
  const sent: string[] = [];
  const log = { workers: 0, sigs: 0, signals: [] as string[] };
  let onMsg: (d: string) => void = () => undefined;
  let onPeer: (b: boolean) => void = () => undefined;
  const sig: SigLike = {
    connect: () => Promise.resolve({ peerPresent: false }),
    send: (d) => sent.push(d),
    onMessage: (cb) => (onMsg = cb),
    onPeer: (cb) => (onPeer = cb),
    onClosed: () => undefined,
    markActive: () => undefined,
    bye: (r) => sent.push(`BYE:${r}`),
  };
  const dc1 = fakeDc();
  let rebuilt: (dc: RTCDataChannel) => void = () => undefined;
  const peer: PeerLike = {
    handleSignal: (m) => {
      log.signals.push(m.type);
      return Promise.resolve();
    },
    start: () => Promise.resolve(),
    channel: Promise.resolve(dc1),
    onPath: () => undefined,
    onRebuilt: (cb) => (rebuilt = cb),
    onError: () => undefined,
    close: () => undefined,
  };
  const env: SenderDepsEnv = {
    api: {
      createSlot: () =>
        new Promise((r) => {
          const done = () => r({ slotId: SLOT, senderToken: 'TOKEN', expiresAt: '2026-11-11T12:15:00Z' });
          if (opts.holdSlot) releaseSlot = done;
          else done();
        }),
      turn: () => Promise.resolve({ iceServers: [], ttl: 1 }),
    },
    origin: 'https://beam.example',
    build: 'test',
    label: 'Firefox on Linux',
    webrtc: true,
    newWorker: () => {
      log.workers++;
      return { rpc, terminate: () => undefined };
    },
    newSignalling: () => {
      log.sigs++;
      return sig;
    },
    newPeer: () => peer,
    wakeLock: { acquire: () => undefined, release: () => undefined },
    randomBytes: (n) => new Uint8Array(n).fill(9),
    selection: () => ({ files: [{ size: 5, name: 'a.txt' } as File], paths: ['a.txt'], dirs: [] }),
    graceMs: 80,
  };
  return {
    env,
    calls,
    sent,
    log,
    fire,
    dc1,
    rebuild: (dc: RTCDataChannel) => rebuilt(dc),
    releaseInit: () => releaseInit(),
    releaseSlot: () => releaseSlot(),
    msg: (d: string) => onMsg(d),
    peerPresent: (b: boolean) => onPeer(b),
    next: (m: SealedSigMessage) => (next = m),
  };
}

async function start(r: ReturnType<typeof rig>) {
  const { SenderFlow } = await import('./sender.svelte');
  const { SenderDeps } = await import('./sender.deps');
  const deps = new SenderDeps(r.env);
  const flow = new SenderFlow(deps);
  flow.dispatch({ type: 'pick', items: [{ path: 'a.txt', kind: 'file', size: 5 }] });
  flow.dispatch({ type: 'share' });
  return { flow, deps };
}

describe('SenderDeps lifecycle', () => {
  it('a cancel while init is pending never joins signalling or sends HELLO', async () => {
    const r = rig({ holdInit: true });
    const { flow } = await start(r);
    await tick();
    expect(flow.state.phase).toBe('sharing');
    flow.dispatch({ type: 'cancel' });
    r.releaseInit();
    await tick(1100);
    expect(r.log.sigs).toBe(0);
    expect(r.sent).not.toContain('HELLO');
  });

  it('a stop while createSlot is pending leaves no worker and no stale slot', async () => {
    const r = rig({ holdSlot: true });
    const { flow, deps } = await start(r);
    expect(flow.state.phase).toBe('creating');
    flow.dispatch({ type: 'cancel' }); // sign-out: the flow is terminal; the session then calls abort()
    deps.abort();
    r.releaseSlot();
    await tick();
    expect(r.log.workers).toBe(0);
    expect(flow.state.slot).toBeNull();
  });

  it('after done a dropped channel is rebuilt, the receiver completes, then bye', async () => {
    const r = rig();
    const { flow } = await start(r);
    await tick();
    r.peerPresent(true);
    r.msg(hello);
    r.msg(confirm);
    await tick();
    r.msg(sealed);
    await tick();
    flow.dispatch({ type: 'allow' });
    await tick();
    r.fire('progress', { doneBytes: 5, ackedBytes: 5, totalBytes: 5 });
    r.fire('done', {});
    await tick();
    expect(flow.state.phase).toBe('done');

    // The channel drops before the receiver got the sealed done frame; the receiver is still in signalling.
    (r.dc1 as unknown as { close(): void }).close();
    r.next({ type: 'sdp', kind: 'offer', sdp: 'x' } as unknown as SealedSigMessage);
    r.msg(sealed);
    await tick();
    expect(r.log.signals).toContain('sdp'); // a rebuilt negotiation is still served
    expect(r.sent).not.toContain('BYE:done');
    const opened = r.calls.filter((c) => c === 'channelOpened').length;
    const dc2 = fakeDc();
    r.rebuild(dc2);
    await tick();
    expect(r.calls.filter((c) => c === 'channelOpened').length).toBe(opened + 1); // done is re-sent
    expect(r.calls).not.toContain('cancel');
    expect(flow.state.phase).toBe('done'); // nothing from the old run reaches the flow

    // The receiver completes and leaves: signalling peer gone, then the channel closes.
    r.peerPresent(false);
    expect(r.sent).not.toContain('BYE:done');
    (dc2 as unknown as { close(): void }).close();
    await tick();
    expect(r.sent).toContain('BYE:done');
    expect(r.calls).toContain('cancel');
  });

  it('after done with no rebuild, the grace ends the run with bye(done)', async () => {
    const r = rig();
    const { flow } = await start(r);
    await tick();
    r.peerPresent(true);
    r.msg(hello);
    r.msg(confirm);
    await tick();
    r.msg(sealed);
    await tick();
    flow.dispatch({ type: 'allow' });
    await tick();
    r.fire('progress', { doneBytes: 5, ackedBytes: 5, totalBytes: 5 });
    r.fire('done', {});
    await tick();
    expect(r.sent).not.toContain('BYE:done');
    await tick(120);
    expect(r.sent).toContain('BYE:done');
    expect(r.calls).toContain('cancel');
  });
});

// frontend.md "Leaving the sender page": pagehide gives no time for queued sealed messages, so leave() sends bye
// at once, in a live send and in the done grace.
describe('SenderDeps.leave', () => {
  it('a live send: cancel then leave sends bye(cancel) synchronously', async () => {
    const r = rig();
    const { flow, deps } = await start(r);
    await tick();
    r.peerPresent(true);
    r.msg(hello);
    r.msg(confirm);
    await tick();
    flow.dispatch({ type: 'cancel' });
    deps.leave();
    expect(r.sent).toContain('BYE:cancel');
    deps.leave();
    expect(r.sent.filter((s) => s.startsWith('BYE')).length).toBe(1);
  });

  it('the done grace: leave ends it with bye(done) before the grace runs out', async () => {
    const r = rig();
    const { flow, deps } = await start(r);
    await tick();
    r.peerPresent(true);
    r.msg(hello);
    r.msg(confirm);
    await tick();
    r.msg(sealed);
    await tick();
    flow.dispatch({ type: 'allow' });
    await tick();
    r.fire('progress', { doneBytes: 5, ackedBytes: 5, totalBytes: 5 });
    r.fire('done', {});
    await tick();
    expect(flow.state.phase).toBe('done');
    expect(r.sent).not.toContain('BYE:done');
    deps.leave();
    expect(r.sent).toContain('BYE:done');
  });

  it('nothing to leave before a slot exists', async () => {
    const r = rig({ holdSlot: true });
    const { deps } = await start(r);
    deps.leave();
    expect(r.sent).toEqual([]);
  });
});
