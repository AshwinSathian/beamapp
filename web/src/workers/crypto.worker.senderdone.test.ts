// WRK-CRYPTO (fix round 3): a sender `done` is not terminal; the sealed done frame must reach the receiver.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkerHost } from './crypto.worker';
import {
  RpcPeer,
  type Handlers,
  type MainEvents,
  type MainMethods,
  type RpcPort,
  type WorkerEvents,
  type WorkerMethods,
} from './rpc';

class Port implements RpcPort {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  peer!: Port;
  postMessage(msg: unknown, transfer?: Transferable[]) {
    const m = transfer?.length ? structuredClone(msg, { transfer }) : msg;
    const peer = this.peer;
    queueMicrotask(() => peer.onmessage?.({ data: m }));
  }
}
type Main = RpcPeer<MainMethods, WorkerMethods, MainEvents, WorkerEvents>;
const sinks = {
  sinkOpen: () => Promise.resolve(null),
  sinkWrite: () => Promise.resolve(null),
  sinkClose: () => Promise.resolve(null),
  sinkAbort: () => Promise.resolve(null),
} as unknown as Handlers<MainMethods>;
function host(h: Handlers<MainMethods> = {} as Handlers<MainMethods>): Main {
  const a = new Port();
  const b = new Port();
  a.peer = b;
  b.peer = a;
  createWorkerHost(b);
  return new RpcPeer<MainMethods, WorkerMethods, MainEvents, WorkerEvents>(a, h);
}
const kLink = new Uint8Array(16).fill(7);
const slotId = new Uint8Array(16).fill(9);

afterEach(() => {
  vi.useRealTimers();
});

async function pair() {
  const s = host();
  const r = host(sinks);
  const { hello: a } = await s.call('init', { role: 's', kLink, slotId, proto: 1, build: 't' });
  const { hello: b } = await r.call('init', { role: 'r', kLink, slotId, proto: 1, build: 't' });
  const cs = await s.call('peerHello', { d: b });
  const cr = await r.call('peerHello', { d: a });
  await r.call('peerConfirm', { d: cs.confirm });
  await s.call('peerConfirm', { d: cr.confirm });
  return { s, r };
}

vi.setConfig({ testTimeout: 60_000 }); // real-time waits under CPU load

describe('sender done is not terminal', () => {
  it('the receiver completes, a reconnect re-sends done, and cancel ends the worker', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { s, r } = await pair();
    let resent = false;
    let reconnected = false;
    s.on('frameOut', ({ frame }) => {
      if (reconnected) resent = true;
      else r.emit('frameIn', { frame }, [frame]);
    });
    r.on('frameOut', ({ frame }) => {
      s.emit('frameIn', { frame }, [frame]);
    });
    let senderDone = false;
    s.on('done', () => {
      senderDone = true;
    });
    let receiverDones = 0;
    const first = new Promise<void>((res) =>
      r.on('done', () => {
        receiverDones++;
        res();
      }),
    );
    r.on('manifest', () => void r.call('accept', { verify: false }));
    await r.call('startReceiver', null);
    await s.call('startSender', {
      files: [new File([new Uint8Array(50000).fill(3)], 'a.bin')],
      paths: ['a.bin'],
      dirs: [],
    });
    await r.call('channelOpened', null);
    await s.call('channelOpened', null);
    await first;
    await vi.advanceTimersByTimeAsync(0);
    expect(senderDone).toBe(true);
    expect(receiverDones).toBe(1);

    // reconnect after sender done: channelOpened is accepted, not bad_state
    reconnected = true;
    await s.call('channelOpened', null);
    await vi.advanceTimersByTimeAsync(0);
    // real macrotask yields (setImmediate is not faked); microtasks alone are not enough under load
    for (const end = Date.now() + 30_000; Date.now() < end && !resent;)
      await new Promise((res) => setImmediate(res));
    expect(resent).toBe(true); // engine.md 6: done is sent again

    // cancel after done is a no-op for the engine and ends the worker
    await s.call('cancel', null);
    await vi.advanceTimersByTimeAsync(5000);
    const e = await s.call('sealSig', { msg: { type: 'allow' } }).catch((x: unknown) => x);
    expect((e as { code?: string }).code).toBe('bad_state');
  });
});
