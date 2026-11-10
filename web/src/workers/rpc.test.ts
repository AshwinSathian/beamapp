// Contract tests for RpcPeer (WRK-CRYPTO). Rules: rpc.ts header.
import { describe, expect, it } from 'vitest';
import { RpcPeer, type RpcPort } from './rpc';
import { HandshakeError, ProtocolError, SinkError } from '../engine/errors';
import { AppError } from '../flows/errors';

type AMethods = {
  add: { params: { a: number; b: number }; result: number };
  fail: { params: { kind: string }; result: null };
};
type BMethods = {
  echo: { params: string; result: string };
};
type AEv = {
  tick: { n: number };
};
type BEv = {
  hello: string;
};

class Port implements RpcPort {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  peer!: Port;
  readonly sent: { msg: unknown; transfer: Transferable[] | undefined }[] = [];
  postMessage(msg: unknown, transfer?: Transferable[]) {
    this.sent.push({ msg, transfer });
    const peer = this.peer;
    queueMicrotask(() => peer.onmessage?.({ data: msg }));
  }
}
function ports(): [Port, Port] {
  const a = new Port();
  const b = new Port();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

function setup() {
  const [pa, pb] = ports();
  const a = new RpcPeer<AMethods, BMethods, AEv, BEv>(pa, {
    add: async ({ a: x, b: y }) => x + y,
    fail: async ({ kind }) => {
      if (kind === 'protocol') throw new ProtocolError('auth_failed');
      if (kind === 'handshake') throw new HandshakeError('confirm_failed');
      if (kind === 'sink') throw new SinkError('disk_full');
      if (kind === 'app') throw new AppError('peer_left');
      throw new Error('secret detail that must not cross');
    },
  });
  const b = new RpcPeer<BMethods, AMethods, BEv, AEv>(pb, { echo: async (s) => s });
  return { a, b, pa, pb };
}

describe('RpcPeer', () => {
  it('calls both ways', async () => {
    const { a, b } = setup();
    expect(await b.call('add', { a: 2, b: 3 })).toBe(5);
    expect(await a.call('echo', 'hi')).toBe('hi');
  });

  it('concurrent calls resolve to their own results', async () => {
    const { b } = setup();
    const rs = await Promise.all([1, 2, 3, 4].map((n) => b.call('add', { a: n, b: n })));
    expect(rs).toEqual([2, 4, 6, 8]);
  });

  it.each([
    ['protocol', ProtocolError, 'auth_failed'],
    ['handshake', HandshakeError, 'confirm_failed'],
    ['sink', SinkError, 'disk_full'],
    ['app', AppError, 'peer_left'],
  ] as const)('a %s error is re-thrown as the same class and code', async (kind, Cls, code) => {
    const { b } = setup();
    const e = await b.call('fail', { kind }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Cls);
    expect((e as { code: string }).code).toBe(code);
  });

  it('other errors become AppError(unexpected) without leaking the message', async () => {
    const { b, pa } = setup();
    const e = await b.call('fail', { kind: 'other' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AppError);
    expect((e as AppError).code).toBe('unexpected');
    expect(JSON.stringify(pa.sent.map((s) => s.msg))).not.toContain('secret detail');
  });

  it('unknown method -> unknown_method', async () => {
    const { b } = setup();
    const e = await (b as unknown as { call(m: string, p: unknown): Promise<unknown> })
      .call('nope', null)
      .catch((x: unknown) => x);
    expect((e as { code: string }).code).toBe('unknown_method');
  });

  it('events reach listeners; transfer lists are passed to postMessage', async () => {
    const { a, b, pb } = setup();
    const ticks: number[] = [];
    b.on('tick', (p) => ticks.push(p.n));
    a.emit('tick', { n: 1 });
    a.emit('tick', { n: 2 });
    const buf = new ArrayBuffer(8);
    b.emit('hello', 'x', [buf]);
    await new Promise((r) => setTimeout(r, 0));
    expect(ticks).toEqual([1, 2]);
    expect(pb.sent.at(-1)?.transfer).toEqual([buf]);
  });

  it('ignores malformed messages and responses for unknown ids', async () => {
    const { b, pb } = setup();
    pb.onmessage?.({ data: 'garbage' });
    pb.onmessage?.({ data: { k: 'res', id: 999, ok: true, v: 1 } });
    pb.onmessage?.({ data: { k: 'weird' } });
    expect(await b.call('add', { a: 1, b: 1 })).toBe(2);
  });

  it('request ids are positive and increasing', async () => {
    const { b, pb } = setup();
    await b.call('add', { a: 1, b: 1 });
    await b.call('add', { a: 1, b: 1 });
    const ids = pb.sent.map((s) => (s.msg as { id: number }).id);
    expect(ids[0]).toBeGreaterThan(0);
    expect(ids[1]).toBeGreaterThan(ids[0]!);
  });
});
