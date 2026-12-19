// FIX-BACKPRESSURE (audit E8): frames posted to the main thread but not yet relayed count as buffered, so a
// `buffered` report of an empty RTCDataChannel does not let the sender refill while the queue is still full.
import { describe, expect, it } from 'vitest';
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
import { P } from '../engine/params';

class Port implements RpcPort {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  peer!: Port;
  postMessage(msg: unknown) {
    const peer = this.peer;
    queueMicrotask(() => peer.onmessage?.({ data: msg }));
  }
}
type Main = RpcPeer<MainMethods, WorkerMethods, MainEvents, WorkerEvents>;
const okSinks: Handlers<MainMethods> = {
  sinkOpen: () => Promise.resolve(null),
  sinkWrite: () => Promise.resolve(null),
  sinkClose: () => Promise.resolve(null),
  sinkAbort: () => Promise.resolve(null),
};
function host(sinks: Handlers<MainMethods> = okSinks): Main {
  const a = new Port();
  const b = new Port();
  a.peer = b;
  b.peer = a;
  createWorkerHost(b, { allowVerify: false });
  return new RpcPeer<MainMethods, WorkerMethods, MainEvents, WorkerEvents>(a, sinks);
}
const kLink = new Uint8Array(16).fill(7);
const slotId = new Uint8Array(16).fill(9);
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
};

describe('crypto worker backpressure', () => {
  it('a report of an empty channel does not refill while frames are still queued to the main thread', async () => {
    const s = host();
    const r = host();
    const { hello: hs } = await s.call('init', { role: 's', kLink, slotId, proto: 1, build: 't' });
    const { hello: hr } = await r.call('init', { role: 'r', kLink, slotId, proto: 1, build: 't' });
    const cs = await s.call('peerHello', { d: hr });
    const cr = await r.call('peerHello', { d: hs });
    await r.call('peerConfirm', { d: cs.confirm });
    await s.call('peerConfirm', { d: cr.confirm });

    // The "main thread": relays a frame to the receiver and reports an empty channel, or holds it.
    const held: ArrayBuffer[] = [];
    let hold = false;
    const relay = (frame: ArrayBuffer) => {
      s.emit('relayed', { bytes: frame.byteLength });
      r.emit('frameIn', { frame });
      s.emit('buffered', { bytes: 0 });
    };
    s.on('frameOut', ({ frame }) => {
      if (hold) held.push(frame);
      else relay(frame);
    });
    r.on('frameOut', ({ frame }) => s.emit('frameIn', { frame }));
    r.on('manifest', () => void r.call('accept', { verify: false }));
    r.on('progress', ({ doneBytes }) => {
      if (doneBytes > 0) hold = true; // data is flowing: from now on the main thread falls behind
    });
    await r.call('startReceiver', null);
    await s.call('startSender', {
      files: [new File([new Uint8Array(32 << 20)], 'big.bin')],
      paths: ['big.bin'],
      dirs: [],
    });
    await r.call('channelOpened', null);
    await s.call('channelOpened', null);
    await settle();
    expect(hold).toBe(true);

    const queued = () => held.reduce((n, f) => n + f.byteLength, 0);
    // The pause check runs before each read, so up to encryptInFlight frames already sealing still go out.
    const slack = P.transfer.encryptInFlight * P.frame.maxMessage;
    expect(queued()).toBeLessThanOrEqual(P.transfer.sendPauseBufferedBytes + slack);
    // The main thread catches up by one frame and finds the RTCDataChannel empty.
    relay(held.shift() as ArrayBuffer);
    await settle();
    expect(queued()).toBeLessThanOrEqual(P.transfer.sendPauseBufferedBytes + slack);
    // Once it relays enough to fall to the resume threshold the sender continues.
    while (queued() > P.transfer.sendResumeBufferedBytes) relay(held.shift() as ArrayBuffer);
    const before = queued();
    await settle();
    expect(queued()).toBeGreaterThan(before);
    await s.call('cancel', null);
    await r.call('cancel', null);
  });
});
