// Q68: a receiver's accept{verify:true} must not make the sender hash (BLAKE3 is WebAssembly; the page's CSP forbids it).
import { describe, expect, it, vi } from 'vitest';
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

vi.setConfig({ testTimeout: 60_000 });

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
function host(h: Handlers<MainMethods>, allowVerify?: boolean): Main {
  const a = new Port();
  const b = new Port();
  a.peer = b;
  b.peer = a;
  createWorkerHost(b, allowVerify === undefined ? {} : { allowVerify });
  return new RpcPeer<MainMethods, WorkerMethods, MainEvents, WorkerEvents>(a, h);
}
const kLink = new Uint8Array(16).fill(7);
const slotId = new Uint8Array(16).fill(9);

/** A sender host (with the given gate) sends one file to a receiver that asks for verify:true. */
async function run(allowVerify: boolean | undefined) {
  const s = host({} as Handlers<MainMethods>, allowVerify);
  const r = host(sinks);
  const { hello: a } = await s.call('init', { role: 's', kLink, slotId, proto: 1, build: 't' });
  const { hello: b } = await r.call('init', { role: 'r', kLink, slotId, proto: 1, build: 't' });
  const cs = await s.call('peerHello', { d: b });
  const cr = await r.call('peerHello', { d: a });
  await r.call('peerConfirm', { d: cs.confirm });
  await s.call('peerConfirm', { d: cr.confirm });
  s.on('frameOut', ({ frame }) => {
    r.emit('frameIn', { frame }, [frame]);
  });
  r.on('frameOut', ({ frame }) => {
    s.emit('frameIn', { frame }, [frame]);
  });
  const out: { digests?: unknown; error?: string } = {};
  const settled = new Promise<void>((res) => {
    r.on('done', (d) => {
      out.digests = d.digests;
      res();
    });
    r.on('error', (e) => {
      out.error = e.code;
      res();
    });
  });
  r.on('manifest', () => void r.call('accept', { verify: true }));
  await r.call('startReceiver', null);
  await s.call('startSender', {
    files: [new File([new Uint8Array(50000).fill(3)], 'a.bin')],
    paths: ['a.bin'],
    dirs: [],
  });
  await r.call('channelOpened', null);
  await s.call('channelOpened', null);
  await settled;
  return out;
}

describe('sender ignores accept{verify:true} when verification is disabled', () => {
  it('gate on (default): digests reach the receiver', async () => {
    const o = await run(undefined);
    expect(o.error).toBeUndefined();
    expect(o.digests).toHaveLength(1);
  });
  it('gate off: the sender sends no digests (the receiver that insisted on them refuses the done)', async () => {
    const o = await run(false);
    expect(o.digests).toBeUndefined();
    expect(o.error).toBe('bad_message');
  });
});
