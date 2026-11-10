// Contract tests for SignallingClient, SeqGuard, closeToErrorCode, wsUrl (NET-SIGNAL). Rules: signalling.ts header.
import { beforeEach, describe, expect, it } from 'vitest';
import { REJOIN_BACKOFF_MS, SeqGuard, SignallingClient, closeToErrorCode, wsUrl } from './signalling';
import { FakeWebSocket } from './testing/fakeWebSocket';
import { FakeClock } from '../engine/testing/loopback';
import { ProtocolError } from '../engine/errors';

const SLOT = 'S'.repeat(22);
const TOK = 'T'.repeat(22);

function make(clock = new FakeClock()) {
  const c = new SignallingClient({
    origin: 'https://beam.example',
    slotId: SLOT,
    role: 's',
    token: TOK,
    proto: 1,
    build: 'b1',
    WebSocket: FakeWebSocket,
    clock,
  });
  return { c, clock };
}

/** Opens the current socket and answers joined. */
function accept(ws: FakeWebSocket, resume: string, peer = false) {
  if (ws.readyState === 0) ws.serverOpen();
  ws.serverSend({ t: 'joined', peer, resume });
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => FakeWebSocket.reset());

describe('wsUrl', () => {
  it.each([
    ['https://beam.example', 'wss://beam.example/ws'],
    ['http://127.0.0.1:8792', 'ws://127.0.0.1:8792/ws'],
  ])('%s -> %s', (o, u) => expect(wsUrl(o)).toBe(u));
});

describe('closeToErrorCode', () => {
  it.each<[number, string | undefined, string]>([
    [4001, undefined, 'proto_mismatch'],
    [1008, 'proto_unsupported', 'proto_mismatch'],
    [4004, undefined, 'slot_not_found'],
    [1008, 'slot_not_found', 'slot_not_found'],
    [1008, 'slot_expired', 'slot_expired'],
    [4009, undefined, 'already_claimed'],
    [1008, 'role_taken', 'already_claimed'],
    [4008, undefined, 'rate_limited'],
    [1008, 'rate_limited', 'rate_limited'],
    [1008, 'bad_token', 'unexpected'],
    [1006, undefined, 'host_offline'],
    [1011, undefined, 'host_offline'],
    [1012, undefined, 'host_offline'],
    [4004, 'session_lost', 'host_offline'],
  ])('%i %s -> %s', (code, err, want) => expect(closeToErrorCode(code, err)).toBe(want));
});

describe('connect', () => {
  it('opens /ws and sends join first', async () => {
    const { c } = make();
    const p = c.connect();
    const ws = FakeWebSocket.last;
    expect(ws.url).toBe('wss://beam.example/ws');
    ws.serverOpen();
    expect(ws.sentJson[0]).toEqual({ t: 'join', slot: SLOT, role: 's', tok: TOK, proto: 1, build: 'b1' });
    ws.serverSend({ t: 'joined', peer: true, resume: 'R1' });
    await expect(p).resolves.toEqual({ peerPresent: true });
  });

  it.each([
    [4001, 'proto_mismatch'],
    [4004, 'slot_not_found'],
    [4009, 'already_claimed'],
    [1006, 'host_offline'],
  ])('close %i before joined rejects with %s', async (code, want) => {
    const { c } = make();
    const p = c.connect();
    FakeWebSocket.last.serverOpen();
    FakeWebSocket.last.serverClose(code);
    await expect(p).rejects.toMatchObject({ code: want });
  });

  it('an err message before the close decides the code', async () => {
    const { c } = make();
    const p = c.connect();
    const ws = FakeWebSocket.last;
    ws.serverOpen();
    ws.serverSend({ t: 'err', code: 'slot_expired' });
    ws.serverClose(1008);
    await expect(p).rejects.toMatchObject({ code: 'slot_expired' });
  });
});

describe('messages', () => {
  it('send wraps d in {t:msg}; incoming msg and peer are dispatched', async () => {
    const { c } = make();
    const got: string[] = [];
    const peers: boolean[] = [];
    c.onMessage((d) => got.push(d));
    c.onPeer((p) => peers.push(p));
    const p = c.connect();
    accept(FakeWebSocket.last, 'R1');
    await p;
    c.send('AAA');
    const ws = FakeWebSocket.last;
    expect(ws.sentJson.at(-1)).toEqual({ t: 'msg', d: 'AAA' });
    ws.serverSend({ t: 'msg', d: 'BBB' });
    ws.serverSend({ t: 'peer', state: 'present' });
    ws.serverSend({ t: 'peer', state: 'gone' });
    expect(got).toEqual(['BBB']);
    expect(peers).toEqual([true, false]);
  });

  it('sends before joined are queued and flushed in order', async () => {
    const { c } = make();
    const p = c.connect();
    c.send('1');
    c.markActive();
    c.send('2');
    const ws = FakeWebSocket.last;
    ws.serverOpen();
    expect(ws.sentJson.map((m) => m.t)).toEqual(['join']);
    ws.serverSend({ t: 'joined', peer: false, resume: 'R1' });
    await p;
    expect(ws.sentJson.slice(1)).toEqual([{ t: 'msg', d: '1' }, { t: 'active' }, { t: 'msg', d: '2' }]);
  });

  it('bye sends bye, closes 1000, never rejoins or calls onClosed', async () => {
    const { c, clock } = make();
    let closed = false;
    c.onClosed(() => (closed = true));
    const p = c.connect();
    accept(FakeWebSocket.last, 'R1');
    await p;
    c.bye('done');
    const ws = FakeWebSocket.last;
    expect(ws.sentJson.at(-1)).toEqual({ t: 'bye', reason: 'done' });
    expect(ws.closedByClient?.code).toBe(1000);
    clock.advance(60_000);
    expect(FakeWebSocket.all).toHaveLength(1);
    expect(closed).toBe(false);
  });
});

describe('rejoin', () => {
  it('backoff schedule is 250, 500, 1000, 2000, 4000 ms', () => {
    expect(REJOIN_BACKOFF_MS).toEqual([250, 500, 1000, 2000, 4000]);
  });

  it('rejoins after an unexpected close with the resume token, then flushes the queue', async () => {
    const { c, clock } = make();
    const peers: boolean[] = [];
    c.onPeer((p) => peers.push(p));
    const p = c.connect();
    accept(FakeWebSocket.last, 'R1');
    await p;
    FakeWebSocket.last.serverClose(1006);
    c.send('queued');
    clock.advance(249);
    expect(FakeWebSocket.all).toHaveLength(1);
    clock.advance(1);
    expect(FakeWebSocket.all).toHaveLength(2);
    const ws2 = FakeWebSocket.last;
    ws2.serverOpen();
    expect(ws2.sentJson[0]).toEqual({ t: 'rejoin', resume: 'R1', proto: 1, build: 'b1' });
    ws2.serverSend({ t: 'joined', peer: true, resume: 'R2' });
    await flush();
    expect(ws2.sentJson.slice(1)).toEqual([{ t: 'msg', d: 'queued' }]);
    expect(peers).toEqual([true]);

    // the resume token is single use: the next rejoin uses R2
    ws2.serverClose(1006);
    clock.advance(250);
    FakeWebSocket.last.serverOpen();
    expect(FakeWebSocket.last.sentJson[0]).toMatchObject({ t: 'rejoin', resume: 'R2' });
  });

  it('failed attempts follow the schedule, then onClosed once', async () => {
    const { c, clock } = make();
    const closed: number[] = [];
    c.onClosed((code) => closed.push(code));
    const p = c.connect();
    accept(FakeWebSocket.last, 'R1');
    await p;
    FakeWebSocket.last.serverClose(1006);
    for (const delay of REJOIN_BACKOFF_MS) {
      const before = FakeWebSocket.all.length;
      clock.advance(delay - 1);
      expect(FakeWebSocket.all).toHaveLength(before);
      clock.advance(1);
      expect(FakeWebSocket.all).toHaveLength(before + 1);
      FakeWebSocket.last.serverClose(1006);
    }
    clock.advance(60_000);
    expect(FakeWebSocket.all).toHaveLength(1 + REJOIN_BACKOFF_MS.length);
    expect(closed).toEqual([1006]);
  });

  it('a successful rejoin resets the attempt count', async () => {
    const { c, clock } = make();
    const p = c.connect();
    accept(FakeWebSocket.last, 'R1');
    await p;
    FakeWebSocket.last.serverClose(1006);
    clock.advance(250);
    FakeWebSocket.last.serverClose(1006); // attempt 1 failed
    clock.advance(500);
    accept(FakeWebSocket.last, 'R2'); // attempt 2 succeeded
    FakeWebSocket.last.serverClose(1006);
    const before = FakeWebSocket.all.length;
    clock.advance(250); // back to the first delay
    expect(FakeWebSocket.all).toHaveLength(before + 1);
  });

  it('bad_token on rejoin makes the next attempt a full join', async () => {
    const { c, clock } = make();
    const p = c.connect();
    accept(FakeWebSocket.last, 'R1');
    await p;
    FakeWebSocket.last.serverClose(1006);
    clock.advance(250);
    const ws = FakeWebSocket.last;
    ws.serverOpen();
    ws.serverSend({ t: 'err', code: 'bad_token' });
    ws.serverClose(1008);
    clock.advance(500);
    FakeWebSocket.last.serverOpen();
    expect(FakeWebSocket.last.sentJson[0]).toEqual({
      t: 'join',
      slot: SLOT,
      role: 's',
      tok: TOK,
      proto: 1,
      build: 'b1',
    });
  });

  it.each([4001, 4004, 4009])('fatal close %i: no retry, onClosed at once', async (code) => {
    const { c, clock } = make();
    const closed: number[] = [];
    c.onClosed((x) => closed.push(x));
    const p = c.connect();
    accept(FakeWebSocket.last, 'R1');
    await p;
    FakeWebSocket.last.serverClose(code);
    expect(closed).toEqual([code]);
    clock.advance(60_000);
    expect(FakeWebSocket.all).toHaveLength(1);
  });
});

describe('SeqGuard', () => {
  const replay = (f: () => void) => {
    try {
      f();
    } catch (e) {
      expect(e).toBeInstanceOf(ProtocolError);
      expect((e as ProtocolError).code).toBe('replay');
      return;
    }
    throw new Error('expected replay');
  };

  it('accepts strictly increasing committed seqs, rejects equal or lower with replay', () => {
    const g = new SeqGuard();
    for (const s of [0n, 1n, 5n]) {
      g.check(s);
      g.commit(s);
    }
    for (const bad of [5n, 4n, 0n]) replay(() => g.check(bad));
    g.check(6n);
  });

  it('check does not record: a seq that was only checked can be checked again', () => {
    const g = new SeqGuard();
    g.check(7n);
    g.check(7n);
    g.commit(1n);
    g.check(2n);
  });
});
