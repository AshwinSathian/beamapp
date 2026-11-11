// SenderDeps with the REAL crypto worker host against a receiver driven through its own worker host: the whole
// sender side (handshake, sealed signalling, Allow, data channel bridge, transfer, done, bye) with only the network
// faked (signalling relay and a pair of in-memory data channels). Receiver screens do not exist yet (SCR-RECEIVER).
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000 }); // real crypto under CPU load
import { b64uDecode } from '../engine/bytes';
import { createWorkerHost } from '../workers/crypto.worker';
import {
  RpcPeer,
  type Handlers,
  type MainEvents,
  type MainMethods,
  type RpcPort,
  type WorkerEvents,
  type WorkerMethods,
} from '../workers/rpc';
import { ChannelBridge } from '../net/channelBridge';
import type { PeerLike, SenderDepsEnv, SigLike } from './sender.deps';

beforeAll(() => {
  (globalThis as unknown as { $state: <T>(x: T) => T }).$state = (x) => x;
});

class Port implements RpcPort {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  peer!: Port;
  postMessage(msg: unknown) {
    const peer = this.peer;
    queueMicrotask(() => peer.onmessage?.({ data: msg }));
  }
}
type Main = RpcPeer<MainMethods, WorkerMethods, MainEvents, WorkerEvents>;
function host(sinks: Handlers<MainMethods>): Main {
  const a = new Port();
  const b = new Port();
  a.peer = b;
  b.peer = a;
  createWorkerHost(b);
  return new RpcPeer<MainMethods, WorkerMethods, MainEvents, WorkerEvents>(a, sinks);
}

class FakeDc extends EventTarget {
  readyState = 'open';
  bufferedAmount = 0;
  binaryType = 'arraybuffer';
  #handler: ((e: MessageEvent) => void) | null = null;
  #early: ArrayBuffer[] = [];
  // a real channel is delivered only once the receiver page listens; the test receiver attaches a moment later
  get onmessage() {
    return this.#handler;
  }
  set onmessage(h: ((e: MessageEvent) => void) | null) {
    this.#handler = h;
    if (h) for (const data of this.#early.splice(0)) queueMicrotask(() => h({ data } as MessageEvent));
  }
  onclose: (() => void) | null = null;
  onbufferedamountlow: (() => void) | null = null;
  other!: FakeDc;
  send(data: ArrayBuffer) {
    const o = this.other;
    queueMicrotask(() => {
      if (o.onmessage) o.onmessage({ data } as MessageEvent);
      else o.#early.push(data);
    });
  }
  close() {
    this.readyState = 'closed';
    this.onclose?.();
    this.dispatchEvent(new Event('close'));
  }
}

const wait = async (cond: () => boolean, what: string) => {
  // real-time budget: the crypto worker handshake can take seconds on a loaded machine
  for (const end = Date.now() + 30_000; Date.now() < end && !cond();)
    await new Promise((r) => setTimeout(r, 10));
  if (!cond()) throw new Error(`timeout: ${what}`);
};

async function rig(size: number) {
  {
    const { SenderFlow } = await import('./sender.svelte');
    const { SenderDeps } = await import('./sender.deps');

    const written: Record<number, Uint8Array> = {};
    const sinks: Handlers<MainMethods> = {
      sinkOpen: ({ fileIdx }) => ((written[fileIdx] = new Uint8Array(0)), Promise.resolve(null)),
      sinkWrite: ({ fileIdx, data }) => {
        written[fileIdx] = Uint8Array.from([...(written[fileIdx] as Uint8Array), ...new Uint8Array(data)]);
        return Promise.resolve(null);
      },
      sinkClose: () => Promise.resolve(null),
      sinkAbort: () => Promise.resolve(null),
    };
    const noSinks = {} as unknown as Handlers<MainMethods>;
    const sRpc = host(noSinks);
    const rRpc = host(sinks);

    // signalling relay: sender's SigLike and the receiver side driven below
    const log: string[] = [];
    let toSender: (d: string) => void = () => undefined;
    let peerCb: (b: boolean) => void = () => undefined;
    const toReceiver: string[] = [];
    let receiverIn: (d: string) => void = (d) => toReceiver.push(d);
    const sig: SigLike = {
      connect: () => Promise.resolve({ peerPresent: false }),
      send: (d) => queueMicrotask(() => receiverIn(d)),
      onMessage: (cb) => (toSender = cb),
      onPeer: (cb) => (peerCb = cb),
      onClosed: () => undefined,
      markActive: () => log.push('active'),
      bye: (r) => log.push(`bye:${r}`),
    };
    const sdc = new FakeDc();
    const rdc = new FakeDc();
    sdc.other = rdc;
    rdc.other = sdc;
    const peer: PeerLike = {
      handleSignal: () => Promise.resolve(),
      start: () => Promise.resolve(),
      channel: Promise.resolve(sdc as unknown as RTCDataChannel),
      onPath: () => undefined,
      onRebuilt: () => undefined,
      onError: () => undefined,
      close: () => undefined,
    };

    const bytes = new Uint8Array(size).map((_, i) => (i * 7 + 3) & 255);
    const file = new File([bytes], 'a.bin');
    const env: SenderDepsEnv = {
      api: {
        createSlot: () =>
          Promise.resolve({
            slotId: 'CQkJCQkJCQkJCQkJCQkJCQ',
            senderToken: 'TOK',
            expiresAt: '2030-01-01T00:00:00Z',
          }),
        turn: () => Promise.resolve({ iceServers: [], ttl: 1 }),
      },
      origin: 'http://x.test',
      build: 't',
      label: 'Firefox on Linux',
      webrtc: true,
      newWorker: () => ({ rpc: sRpc, terminate: () => undefined }),
      newSignalling: () => sig,
      newPeer: () => peer,
      wakeLock: { acquire: () => undefined, release: () => undefined },
      randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
      selection: () => ({ files: [file], paths: ['a.bin'], dirs: [] }),
      graceMs: 200,
    };
    const flow = new SenderFlow(new SenderDeps(env));
    flow.dispatch({ type: 'pick', items: [{ path: 'a.bin', kind: 'file', size: bytes.length }] });
    flow.dispatch({ type: 'share' });
    await wait(() => flow.state.phase === 'sharing', 'sharing');

    // ---- the receiver, from the link ----
    const link = flow.state.slot?.link ?? '';
    const kLink = b64uDecode(link.split('#')[1] as string);
    const slotId = b64uDecode(link.split('/r/')[1]!.split('#')[0] as string);
    const toS = (d: string) => queueMicrotask(() => toSender(d));
    const { hello } = await rRpc.call('init', { role: 'r', kLink, slotId, proto: 1, build: 't' });
    // serialised: concurrent handlers (each awaiting a dynamic import and worker calls) reorder under load
    let chain: Promise<void> = Promise.resolve();
    receiverIn = (d) => {
      chain = chain.then(async () => {
        const { decodeSig } = await import('../engine/aead');
        const f = decodeSig(d);
        if (f.kind === 0 && f.msg.type === 'hello') {
          toS((await rRpc.call('peerHello', { d })).confirm);
        } else if (f.kind === 0) {
          await rRpc.call('peerConfirm', { d });
          toS((await rRpc.call('sealSig', { msg: { type: 'peerInfo', label: 'Chrome on Android' } })).d);
        } else {
          const { msg } = await rRpc.call('openSig', { d });
          if (msg.type === 'allow') {
            log.push('r:allow');
            await rRpc.call('startReceiver', null);
            const bridge = new ChannelBridge({ role: 'r', rpc: rRpc });
            rRpc.on('manifest', () => {
              void rRpc.call('accept', { verify: false });
            });
            await bridge.attach(rdc as unknown as RTCDataChannel);
          }
        }
      });
    };
    toReceiver.splice(0).forEach((d) => receiverIn(d)); // the sender's hello went out before this point
    toS(hello);
    peerCb(true);

    await wait(() => flow.state.phase === 'allowPrompt', 'allowPrompt');
    expect(flow.state.peer?.label).toBe('Chrome on Android');
    expect(flow.state.peer?.sas).toHaveLength(5);
    return { flow, rRpc, log, written, bytes };
  }
}

describe('sender against a real receiver worker', () => {
  it('handshake, Allow, transfer, done, bye: bytes equal', async () => {
    const { flow, log, written, bytes } = await rig(300_000);
    flow.dispatch({ type: 'allow' });
    await wait(
      () => flow.state.phase === 'done',
      `done (at ${flow.state.phase} ${String(flow.state.error)})`,
    );
    expect(written[0]).toEqual(bytes);
    await wait(() => log.includes('bye:done'), 'bye');
    expect(log).toContain('r:allow');
    expect(flow.state.error).toBeNull();
  });

  it('Stop while sending: cancelled, the receiver is told, bye(cancel)', async () => {
    const { flow, rRpc, log } = await rig(40_000_000);
    const told: string[] = [];
    rRpc.on('error', (e) => told.push(e.code));
    flow.dispatch({ type: 'allow' });
    await wait(() => flow.state.phase === 'sending', 'sending');
    flow.dispatch({ type: 'cancel' });
    expect(flow.state.phase).toBe('cancelled');
    await wait(() => told.length > 0, 'receiver told');
    expect(told[0]).toBe('cancelled');
    await wait(() => log.includes('bye:cancel'), 'bye');
  });

  it('Deny: cancelled, no data channel, bye(cancel)', async () => {
    const { flow, log } = await rig(1000);
    flow.dispatch({ type: 'deny' });
    expect(flow.state.phase).toBe('cancelled');
    await wait(() => log.includes('bye:cancel'), 'bye');
    expect(log).not.toContain('r:allow');
  });
});
