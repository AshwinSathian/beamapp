// WRK-CRYPTO: the worker host wired to two in-memory ports (handshake, sealed signalling, a real transfer).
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
import { HandshakeError, ProtocolError } from '../engine/errors';
import { AppError } from '../flows/errors';

class Port implements RpcPort {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  peer!: Port;
  postMessage(msg: unknown) {
    const peer = this.peer;
    queueMicrotask(() => peer.onmessage?.({ data: msg }));
  }
}

type Main = RpcPeer<MainMethods, WorkerMethods, MainEvents, WorkerEvents>;
function host(sinks: Handlers<MainMethods> = noSinks): Main {
  const a = new Port();
  const b = new Port();
  a.peer = b;
  b.peer = a;
  createWorkerHost(b);
  return new RpcPeer<MainMethods, WorkerMethods, MainEvents, WorkerEvents>(a, sinks);
}
const noSinks = {} as unknown as Handlers<MainMethods>;

const kLink = new Uint8Array(16).fill(7);
const slotId = new Uint8Array(16).fill(9);

async function pair(rKLink = kLink) {
  const s = host();
  const r = host();
  const { hello: hs } = await s.call('init', { role: 's', kLink, slotId, proto: 1, build: 't' });
  const { hello: hr } = await r.call('init', { role: 'r', kLink: rKLink, slotId, proto: 1, build: 't' });
  const cs = await s.call('peerHello', { d: hr });
  const cr = await r.call('peerHello', { d: hs });
  return { s, r, cs, cr };
}

describe('crypto worker handshake', () => {
  it('both sides derive the same emoji; sealed signalling round-trips; replay is refused', async () => {
    const { s, r, cs, cr } = await pair();
    const sasR = await r.call('peerConfirm', { d: cs.confirm });
    const sasS = await s.call('peerConfirm', { d: cr.confirm });
    expect(sasS.sas).toEqual(sasR.sas);
    expect(sasS.sas).toHaveLength(5);
    const { d } = await s.call('sealSig', { msg: { type: 'peerInfo', label: 'x' } });
    expect((await r.call('openSig', { d })).msg).toEqual({ type: 'peerInfo', label: 'x' });
    const e = await r.call('openSig', { d }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ProtocolError);
    expect((e as ProtocolError).code).toBe('replay');
    const d2 = (await r.call('sealSig', { msg: { type: 'allow' } })).d;
    expect((await s.call('openSig', { d: d2 })).msg).toEqual({ type: 'allow' });
  });

  it('a different K_link fails confirmation', async () => {
    const { r, cs } = await pair(new Uint8Array(16).fill(8));
    const e = await r.call('peerConfirm', { d: cs.confirm }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HandshakeError);
  });

  it('refuses sealed traffic before confirmation and a proto mismatch', async () => {
    const s = host();
    const r = host();
    await s.call('init', { role: 's', kLink, slotId, proto: 1, build: 't' });
    const e1 = await s.call('sealSig', { msg: { type: 'allow' } }).catch((x: unknown) => x);
    expect(e1).toBeInstanceOf(ProtocolError);
    const { hello } = await r.call('init', { role: 'r', kLink, slotId, proto: 2, build: 't' });
    const e2 = await s.call('peerHello', { d: hello }).catch((x: unknown) => x);
    expect(e2).toBeInstanceOf(AppError);
    expect((e2 as AppError).code).toBe('proto_mismatch');
  });
});

describe('crypto worker transfer', () => {
  it('moves a file through frame events and main-thread sinks, byte for byte', async () => {
    const written: Record<number, Uint8Array> = {};
    const log: string[] = [];
    const sinks: Handlers<MainMethods> = {
      sinkOpen: ({ fileIdx }) => {
        written[fileIdx] = new Uint8Array(0);
        log.push('open');
        return Promise.resolve(null);
      },
      sinkWrite: ({ fileIdx, offset, data }) => {
        const cur = written[fileIdx] as Uint8Array;
        expect(offset).toBe(cur.length);
        written[fileIdx] = Uint8Array.from([...cur, ...new Uint8Array(data)]);
        return Promise.resolve(null);
      },
      sinkClose: () => {
        log.push('close');
        return Promise.resolve(null);
      },
      sinkAbort: () => Promise.resolve(null),
    };
    const s = host();
    const r = host(sinks);
    const { hello: hs } = await s.call('init', { role: 's', kLink, slotId, proto: 1, build: 't' });
    const { hello: hr } = await r.call('init', { role: 'r', kLink, slotId, proto: 1, build: 't' });
    const cs = await s.call('peerHello', { d: hr });
    const cr = await r.call('peerHello', { d: hs });
    await r.call('peerConfirm', { d: cs.confirm });
    await s.call('peerConfirm', { d: cr.confirm });

    const bytes = new Uint8Array(200_000).map((_, i) => (i * 31) & 255);
    s.on('frameOut', ({ frame }) => r.emit('frameIn', { frame }, [frame]));
    r.on('frameOut', ({ frame }) => s.emit('frameIn', { frame }, [frame]));
    const done = Promise.all([
      new Promise((res) => s.on('done', res)),
      new Promise((res) => r.on('done', res)),
    ]);
    const errors: unknown[] = [];
    s.on('error', (e) => errors.push(e));
    r.on('error', (e) => errors.push(e));
    r.on('manifest', () => {
      void r.call('accept', { verify: false });
    });
    await r.call('startReceiver', null);
    await s.call('startSender', {
      files: [new File([bytes], 'a.bin')],
      paths: ['a.bin'],
      dirs: [],
    });
    await r.call('channelOpened', null);
    await s.call('channelOpened', null);
    await done;
    expect(errors).toEqual([]);
    expect(written[0]).toEqual(bytes);
    expect(log).toEqual(['open', 'close']);
  });
});
