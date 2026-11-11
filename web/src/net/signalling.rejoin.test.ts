// NET-SIGNAL fix round 2: join/rejoin bookkeeping, role_taken retry, attempt timeout, bye, slot_closed, openSealedSig.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000 }); // real crypto under CPU load
import {
  ROLE_TAKEN_RETRY_TOTAL_MS,
  SIGNAL_ATTEMPT_TIMEOUT_MS,
  SeqGuard,
  SignallingClient,
  closeToErrorCode,
  openSealedSig,
} from './signalling';
import { FakeWebSocket } from './testing/fakeWebSocket';
import { FakeClock } from '../engine/testing/loopback';
import { ProtocolError } from '../engine/errors';
import { sealSig } from '../engine/aead';

const flush = () => new Promise((r) => setTimeout(r, 0));

function make() {
  const clock = new FakeClock();
  const c = new SignallingClient({
    origin: 'https://beam.example',
    slotId: 'S'.repeat(22),
    role: 's',
    token: 'T'.repeat(22),
    proto: 1,
    build: 'b1',
    WebSocket: FakeWebSocket,
    clock,
  });
  const closed: [number, string][] = [];
  c.onClosed((code, r) => closed.push([code, r]));
  return { c, clock, closed };
}
async function joinedClient() {
  const m = make();
  const p = m.c.connect();
  FakeWebSocket.last.serverOpen();
  FakeWebSocket.last.serverSend({ t: 'joined', peer: false, resume: 'R1' });
  await p;
  return m;
}

beforeEach(() => FakeWebSocket.reset());

describe('join/rejoin bookkeeping', () => {
  it('rejoin socket opened then died before joined: next socket full-joins, slot_not_found -> session_lost', async () => {
    const { clock, closed } = await joinedClient();
    FakeWebSocket.last.serverClose(1006);
    clock.advance(250);
    const r = FakeWebSocket.last;
    r.serverOpen();
    expect(r.sentJson[0]?.t).toBe('rejoin');
    r.serverClose(1006);
    clock.advance(500);
    const j = FakeWebSocket.last;
    j.serverOpen();
    expect(j.sentJson[0]?.t).toBe('join');
    j.serverSend({ t: 'err', code: 'slot_not_found' });
    j.serverClose(4004);
    expect(closed).toEqual([[4004, 'session_lost']]);
  });

  it('rejoin socket that never opened keeps the token', async () => {
    const { clock } = await joinedClient();
    FakeWebSocket.last.serverClose(1006);
    clock.advance(250);
    FakeWebSocket.last.serverClose(1006); // never opened
    clock.advance(500);
    const s = FakeWebSocket.last;
    s.serverOpen();
    expect(s.sentJson[0]).toMatchObject({ t: 'rejoin', resume: 'R1' });
  });
});

describe('role_taken after our own rejoin', () => {
  async function toFallback() {
    const m = await joinedClient();
    FakeWebSocket.last.serverClose(1006);
    m.clock.advance(250);
    FakeWebSocket.last.serverOpen(); // rejoin reaches the server
    FakeWebSocket.last.serverClose(1006);
    m.clock.advance(500); // fallback full join
    return m;
  }
  it('retries 4009 on the fallback join and recovers', async () => {
    const { c, clock, closed } = await toFallback();
    const peers: boolean[] = [];
    c.onPeer((p) => peers.push(p));
    for (let i = 0; i < 5; i++) {
      const ws = FakeWebSocket.last;
      ws.serverOpen();
      expect(ws.sentJson[0]?.t).toBe('join');
      ws.serverSend({ t: 'err', code: 'role_taken' });
      ws.serverClose(4009);
      expect(closed).toEqual([]);
      clock.advance(4000);
    }
    FakeWebSocket.last.serverOpen();
    FakeWebSocket.last.serverSend({ t: 'joined', peer: true, resume: 'R2' });
    expect(peers).toEqual([true]);
    expect(closed).toEqual([]);
  });
  it('gives up with fatal 4009 after ROLE_TAKEN_RETRY_TOTAL_MS', async () => {
    const { clock, closed } = await toFallback();
    for (let t = 0; t <= ROLE_TAKEN_RETRY_TOTAL_MS + 4000 && closed.length === 0; t += 4000) {
      const ws = FakeWebSocket.last;
      ws.serverOpen();
      ws.serverClose(4009, 'role_taken');
      clock.advance(4000);
    }
    expect(closed).toEqual([[4009, 'role_taken']]);
  });
  it('4009 on the first-ever join is fatal at once', async () => {
    const { c } = make();
    const p = c.connect();
    FakeWebSocket.last.serverOpen();
    FakeWebSocket.last.serverClose(4009);
    await expect(p).rejects.toMatchObject({ code: 'already_claimed' });
  });
});

describe('attempt timeout, bye, slot_closed', () => {
  it('a socket stuck connecting rejects connect() after the attempt timeout', async () => {
    const { c, clock } = make();
    const p = c.connect();
    const out = p.catch((e: unknown) => e);
    clock.advance(SIGNAL_ATTEMPT_TIMEOUT_MS);
    expect(await out).toMatchObject({ code: 'host_offline' });
  });
  it('a stuck rejoin attempt is closed and retried', async () => {
    const { clock } = await joinedClient();
    FakeWebSocket.last.serverClose(1006);
    clock.advance(250);
    const stuck = FakeWebSocket.last;
    clock.advance(SIGNAL_ATTEMPT_TIMEOUT_MS);
    expect(stuck.closedByClient).not.toBeNull();
    clock.advance(500);
    expect(FakeWebSocket.last).not.toBe(stuck);
  });
  it('bye() before joined rejects connect()', async () => {
    const { c } = make();
    const p = c.connect();
    c.bye('cancel');
    await expect(p).rejects.toBeInstanceOf(Error);
  });
  it("1000 'slot_closed' after joined is final, maps to slot_expired", async () => {
    const { clock, closed } = await joinedClient();
    FakeWebSocket.last.serverClose(1000, 'slot_closed');
    clock.advance(10_000);
    expect(closed).toEqual([[1000, 'slot_closed']]);
    expect(FakeWebSocket.all).toHaveLength(1);
    expect(closeToErrorCode(1000, 'slot_closed')).toBe('slot_expired');
  });
  it('a literal null frame is ignored', async () => {
    const { c } = await joinedClient();
    const got: string[] = [];
    c.onMessage((d) => got.push(d));
    FakeWebSocket.last.onmessage?.({ data: 'null' });
    FakeWebSocket.last.serverSend({ t: 'msg', d: 'x' });
    expect(got).toEqual(['x']);
  });
});

describe('openSealedSig is self-defending', () => {
  const key = new Uint8Array(32).fill(7);
  const slotId = new Uint8Array(16).fill(1);
  const seal = (seq: bigint) => sealSig(key, slotId, 1, seq, { type: 'allow' });
  it('two concurrent opens of one seq: exactly one succeeds', async () => {
    const guard = new SeqGuard();
    const d = await seal(5n);
    const o = { key, slotId, dirTag: 1 as const, guard };
    const r = await Promise.allSettled([openSealedSig(o, d), openSealedSig(o, d)]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const bad = r.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect(bad.reason).toBeInstanceOf(ProtocolError);
  });
  it('9 then 4 concurrently: second fails', async () => {
    const guard = new SeqGuard();
    const o = { key, slotId, dirTag: 1 as const, guard };
    const [a, b] = [await seal(9n), await seal(4n)];
    await flush();
    const r = await Promise.allSettled([openSealedSig(o, a), openSealedSig(o, b)]);
    expect(r[0]?.status).toBe('fulfilled');
    expect(r[1]?.status).toBe('rejected');
  });
});
