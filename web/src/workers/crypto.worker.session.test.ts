// WRK-CRYPTO (fix rounds): real buffer transfer, terminal sessions, signalling seq parity with SeqGuard.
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
import { b64uEncode } from '../engine/bytes';
import { HandshakeError, ProtocolError } from '../engine/errors';

/** Like a real MessagePort: a transferred ArrayBuffer is detached in the sender. */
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
const noSinks = {} as unknown as Handlers<MainMethods>;
function host(sinks: Handlers<MainMethods> = noSinks): Main {
  const a = new Port();
  const b = new Port();
  a.peer = b;
  b.peer = a;
  createWorkerHost(b);
  return new RpcPeer<MainMethods, WorkerMethods, MainEvents, WorkerEvents>(a, sinks);
}
const kLink = new Uint8Array(16).fill(7);
const slotId = new Uint8Array(16).fill(9);

async function confirmed(rKLink = kLink) {
  const s = host();
  const r = host();
  const { hello: hs } = await s.call('init', { role: 's', kLink, slotId, proto: 1, build: 't' });
  const { hello: hr } = await r.call('init', { role: 'r', kLink: rKLink, slotId, proto: 1, build: 't' });
  const cs = await s.call('peerHello', { d: hr });
  const cr = await r.call('peerHello', { d: hs });
  return { s, r, cs, cr };
}
const code = async (p: Promise<unknown>): Promise<string> => {
  const e = await p.then(
    () => undefined,
    (x: unknown) => x,
  );
  return (e as { code?: string } | undefined)?.code ?? 'resolved';
};

afterEach(() => {
  vi.useRealTimers();
});

describe('crypto worker transfer with real buffer detaching', () => {
  it('moves a multi-chunk file byte for byte (no size_mismatch from a detached plaintext)', async () => {
    const written: Uint8Array[] = [];
    let opened = 0;
    const sinks: Handlers<MainMethods> = {
      sinkOpen: () => {
        opened++;
        return Promise.resolve(null);
      },
      sinkWrite: ({ offset, data }) => {
        expect(offset).toBe(written.reduce((n, c) => n + c.length, 0));
        written.push(new Uint8Array(data));
        return Promise.resolve(null);
      },
      sinkClose: () => Promise.resolve(null),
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

    const bytes = new Uint8Array(1_000_000).map((_, i) => (i * 31 + (i >> 8)) & 255);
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
    await s.call('startSender', { files: [new File([bytes], 'a.bin')], paths: ['a.bin'], dirs: [] });
    await r.call('channelOpened', null);
    await s.call('channelOpened', null);
    await done;
    expect(errors).toEqual([]);
    expect(opened).toBe(1);
    expect(written.length).toBeGreaterThan(1);
    const out = new Uint8Array(bytes.length);
    let o = 0;
    for (const c of written) {
      out.set(c, o);
      o += c.length;
    }
    expect(o).toBe(bytes.length);
    expect(out).toEqual(bytes);
  });
});

describe('crypto worker session is terminal', () => {
  it('after cancel (and after the key wipe) sealSig, openSig and channelOpened refuse', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { s, r, cs, cr } = await confirmed();
    await r.call('peerConfirm', { d: cs.confirm });
    await s.call('peerConfirm', { d: cr.confirm });
    const { d } = await r.call('sealSig', { msg: { type: 'allow' } });
    await s.call('cancel', null);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await code(s.call('sealSig', { msg: { type: 'allow' } }))).toBe('bad_state');
    expect(await code(s.call('openSig', { d }))).toBe('bad_state');
    expect(await code(s.call('channelOpened', null))).toBe('bad_state');
    expect(await code(s.call('startReceiver', null))).toBe('bad_state');
    expect(await code(s.call('init', { role: 's', kLink, slotId, proto: 1, build: 't' }))).toBe('bad_state');
  });

  it('a failed confirm is terminal: a retry with the right tag is refused', async () => {
    const { r, cs } = await confirmed(new Uint8Array(16).fill(8));
    const e = await r.call('peerConfirm', { d: cs.confirm }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HandshakeError);
    expect(await code(r.call('peerConfirm', { d: cs.confirm }))).toBe('bad_state');
    expect(await code(r.call('sealSig', { msg: { type: 'allow' } }))).toBe('bad_state');
  });
});

describe('openSig parity with openSealedSig + SeqGuard', () => {
  async function ready() {
    const { s, r, cs, cr } = await confirmed();
    await r.call('peerConfirm', { d: cs.confirm });
    await s.call('peerConfirm', { d: cr.confirm });
    return { s, r };
  }

  it('a kind 0 payload is bad_kind (not bad_message)', async () => {
    const { s, r } = await ready();
    const plain = b64uEncode(new Uint8Array([0, 123, 125]));
    expect(await code(r.call('openSig', { d: plain }))).toBe('bad_kind');
    expect(await code(s.call('openSig', { d: b64uEncode(new Uint8Array([7, 1, 2])) }))).toBe('bad_kind');
  });

  it('a forged huge seq fails AEAD and is not committed; later genuine seqs still open', async () => {
    const { s, r } = await ready();
    const a = (await s.call('sealSig', { msg: { type: 'peerInfo', label: 'a' } })).d;
    const b = (await s.call('sealSig', { msg: { type: 'peerInfo', label: 'b' } })).d;
    const forged = new Uint8Array(1 + 8 + 16 + 4);
    forged[0] = 1;
    new DataView(forged.buffer).setBigUint64(1, 1n << 40n);
    forged.fill(0xab, 9);
    const e = await r.call('openSig', { d: b64uEncode(forged) }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ProtocolError);
    expect((e as ProtocolError).code).not.toBe('replay');
    expect((await r.call('openSig', { d: a })).msg).toEqual({ type: 'peerInfo', label: 'a' });
    expect((await r.call('openSig', { d: b })).msg).toEqual({ type: 'peerInfo', label: 'b' });
  });

  it('strictly increasing: an older or equal seq is a replay, gaps are fine', async () => {
    const { s, r } = await ready();
    const ds: string[] = [];
    for (let i = 0; i < 3; i++) ds.push((await s.call('sealSig', { msg: { type: 'allow' } })).d);
    await r.call('openSig', { d: ds[2] as string });
    expect(await code(r.call('openSig', { d: ds[1] as string }))).toBe('replay');
    expect(await code(r.call('openSig', { d: ds[2] as string }))).toBe('replay');
  });
});
