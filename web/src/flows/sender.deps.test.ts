// SenderDeps against fakes: the effect wiring from createSlot to the bye after done (no browser, no worker).
import { beforeAll, describe, expect, it } from 'vitest';
import { encodePlainSig } from '../engine/aead';
import { b64uEncode } from '../engine/bytes';
import type { SealedSigMessage } from '../engine/messages';
import type { SenderDepsEnv, SenderRpc, SigLike, PeerLike } from './sender.deps';

beforeAll(() => {
  (globalThis as unknown as { $state: <T>(x: T) => T }).$state = (x) => x;
});

const tick = () => new Promise((r) => setTimeout(r, 5));
const SLOT = b64uEncode(new Uint8Array(16).fill(7));
const sealed = b64uEncode(new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0, 0, ...new Uint8Array(16)]));
const hello = encodePlainSig({ type: 'hello', pk: b64uEncode(new Uint8Array(65)), proto: 1, build: 'x' });
const confirm = encodePlainSig({ type: 'confirm', tag: b64uEncode(new Uint8Array(32)) });

function rig() {
  const calls: { m: string; p: unknown }[] = [];
  const handlers = new Map<string, ((p: never) => void)[]>();
  const fire = (e: string, p: unknown) => handlers.get(e)?.forEach((cb) => cb(p as never));
  let next: SealedSigMessage = { type: 'peerInfo', label: 'Chrome on Android' };
  let kLinkAtInit: Uint8Array | undefined;
  const rpc: SenderRpc = {
    call: ((m: string, p: unknown) => {
      calls.push({ m, p });
      if (m === 'init') {
        kLinkAtInit = (p as { kLink: Uint8Array }).kLink;
        return Promise.resolve({ hello: 'HELLO' });
      }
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
  let onMsg: (d: string) => void = () => undefined;
  let onPeer: (b: boolean) => void = () => undefined;
  const sig: SigLike = {
    connect: () => Promise.resolve({ peerPresent: false }),
    send: (d) => sent.push(d),
    onMessage: (cb) => (onMsg = cb),
    onPeer: (cb) => (onPeer = cb),
    onClosed: () => undefined,
    markActive: () => sent.push('ACTIVE'),
    bye: (r) => sent.push(`BYE:${r}`),
  };
  const dc = Object.assign(new EventTarget(), {
    readyState: 'open',
    bufferedAmount: 0,
    send: () => undefined,
    close: () => undefined,
  }) as unknown as RTCDataChannel;
  const peer: PeerLike = {
    handleSignal: () => Promise.resolve(),
    start: () => Promise.resolve(),
    channel: Promise.resolve(dc),
    onPath: () => undefined,
    onRebuilt: () => undefined,
    onError: () => undefined,
    close: () => undefined,
  };
  const file = { size: 5, name: 'a.txt' } as File;
  const env: SenderDepsEnv = {
    api: {
      createSlot: () =>
        Promise.resolve({ slotId: SLOT, senderToken: 'TOKEN', expiresAt: '2026-11-11T12:15:00Z' }),
      turn: () => Promise.resolve({ iceServers: [], ttl: 1 }),
    },
    origin: 'https://beam.example',
    build: 'test',
    label: 'Firefox on Linux',
    webrtc: true,
    newWorker: () => ({ rpc, terminate: () => undefined }),
    newSignalling: () => sig,
    newPeer: () => peer,
    wakeLock: { acquire: () => sent.push('WL+'), release: () => sent.push('WL-') },
    randomBytes: (n) => new Uint8Array(n).fill(9),
    selection: () => ({ files: [file], paths: ['a.txt'], dirs: [] }),
    graceMs: 50,
  };
  return {
    env,
    calls,
    sent,
    fire,
    kLinkAtInit: () => kLinkAtInit,
    msg: (d: string) => onMsg(d),
    peerPresent: (b: boolean) => onPeer(b),
    next: (m: SealedSigMessage) => (next = m),
  };
}

describe('SenderDeps', () => {
  it('runs a send from createSlot to bye(done)', async () => {
    const { SenderFlow } = await import('./sender.svelte');
    const { SenderDeps } = await import('./sender.deps');
    const r = rig();
    const flow = new SenderFlow(new SenderDeps(r.env));
    flow.dispatch({ type: 'pick', items: [{ path: 'a.txt', kind: 'file', size: 5 }] });
    flow.dispatch({ type: 'share' });
    await tick();
    expect(flow.state.phase).toBe('sharing');
    expect(flow.state.slot?.link).toBe(
      `https://beam.example/r/${SLOT}#${b64uEncode(new Uint8Array(16).fill(9))}`,
    );
    expect(r.kLinkAtInit()?.every((b) => b === 0)).toBe(true); // K_link zero-filled after init
    expect(r.sent[0]).toBe('HELLO');

    r.peerPresent(true);
    expect(flow.state.phase).toBe('handshaking');
    r.msg(hello);
    r.msg(confirm);
    await tick();
    expect(r.sent).toContain('CONFIRM');
    expect(r.sent).toContain('SEALED:peerInfo');
    r.msg(sealed);
    await tick();
    expect(flow.state.phase).toBe('allowPrompt');
    expect(flow.state.peer).toEqual({ label: 'Chrome on Android', sas: ['a', 'b', 'c', 'd', 'e'] });

    flow.dispatch({ type: 'allow' });
    await tick();
    expect(r.sent).toContain('SEALED:allow');
    expect(flow.state.phase).toBe('offering');
    expect(r.sent).toContain('ACTIVE');
    expect(r.calls.map((c) => c.m)).toContain('channelOpened');
    expect(r.calls.map((c) => c.m)).toContain('startSender');

    r.fire('progress', { doneBytes: 2, ackedBytes: 1, totalBytes: 5 });
    expect(flow.state.phase).toBe('sending');
    expect(r.sent).toContain('WL+');
    r.fire('done', {});
    await tick();
    expect(flow.state.phase).toBe('done');
    expect(r.sent).toContain('WL-');
    expect(r.sent).not.toContain('BYE:done'); // held until the receiver is gone or the grace (Q67)
    await new Promise((x) => setTimeout(x, 80));
    expect(r.sent).toContain('BYE:done');
    expect(flow.state.slot).toBeNull();
  });

  it('a worker error fails the flow with its mapped code and cancels the transfer', async () => {
    const { SenderFlow } = await import('./sender.svelte');
    const { SenderDeps } = await import('./sender.deps');
    const r = rig();
    const flow = new SenderFlow(new SenderDeps(r.env));
    flow.dispatch({ type: 'pick', items: [{ path: 'a.txt', kind: 'file', size: 5 }] });
    flow.dispatch({ type: 'share' });
    await tick();
    r.fire('error', { kind: 'handshake', code: 'confirm_failed' });
    await tick();
    expect(flow.state.phase).toBe('failed');
    expect(flow.state.error).toBe('confirm_failed');
    expect(r.sent).toContain('BYE:error');
  });
});
