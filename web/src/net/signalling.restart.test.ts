// Contract tests: server restart and replayed sealed signalling (NET-SIGNAL, plan Review Focus 5).
// Rules: signalling.ts header ("Lost session", SeqGuard, openSealedSig) and protocol.md 2 resume tokens.
// After a restart the server has no slots and no resume tokens (ADR-0006). The client must surface host_offline
// within the rejoin schedule and never hang.
import { beforeEach, describe, expect, it } from 'vitest';
import { REJOIN_BACKOFF_MS, SeqGuard, SignallingClient, closeToErrorCode, openSealedSig } from './signalling';
import { FakeWebSocket } from './testing/fakeWebSocket';
import { FakeClock } from '../engine/testing/loopback';
import { ProtocolError } from '../engine/errors';
import { sealSig } from '../engine/aead';

const SLOT = 'S'.repeat(22);
const TOK = 'T'.repeat(22);
const flush = () => new Promise((r) => setTimeout(r, 0));

function client(role: 's' | 'r', clock: FakeClock) {
  return new SignallingClient({
    origin: 'https://beam.example',
    slotId: SLOT,
    role,
    token: TOK,
    proto: 1,
    build: 'b1',
    WebSocket: FakeWebSocket,
    clock,
  });
}

/** Plays a freshly restarted server on every socket opened after the restart. */
function restartedServer(ws: FakeWebSocket) {
  ws.serverOpen();
  const first = ws.sentJson[0];
  if (first?.t === 'rejoin') {
    ws.serverSend({ t: 'err', code: 'bad_token' });
    ws.serverClose(1008);
  } else {
    ws.serverSend({ t: 'err', code: 'slot_not_found' });
    ws.serverClose(4004);
  }
}

beforeEach(() => FakeWebSocket.reset());

describe('server restart mid-handshake', () => {
  it('both peers surface host_offline (session_lost) within the rejoin schedule, never hang', async () => {
    const clock = new FakeClock();
    const peers = [client('s', clock), client('r', clock)];
    const closed: [number, string][][] = [[], []];
    peers.forEach((c, i) => c.onClosed((code, reason) => closed[i]!.push([code, reason])));

    for (const c of peers) {
      const p = c.connect();
      const ws = FakeWebSocket.last;
      ws.serverOpen();
      ws.serverSend({ t: 'joined', peer: true, resume: 'R1' });
      await p;
    }

    // restart: every open socket closes with 1012; every later socket meets a server that knows nothing
    const opened = FakeWebSocket.all.length;
    for (const ws of FakeWebSocket.all.slice(0, opened)) ws.serverClose(1012);
    const budget = REJOIN_BACKOFF_MS.reduce((a, b) => a + b, 0);
    for (let t = 0; t <= budget && closed.some((c) => c.length === 0); t += 50) {
      clock.advance(50);
      for (const ws of FakeWebSocket.all.slice(opened)) if (ws.readyState === 0) restartedServer(ws);
      await flush();
    }

    for (const c of closed) {
      expect(c).toEqual([[4004, 'session_lost']]);
      expect(closeToErrorCode(c[0]![0], c[0]![1])).toBe('host_offline');
    }
    // no further attempts after giving up
    const n = FakeWebSocket.all.length;
    clock.advance(60_000);
    expect(FakeWebSocket.all).toHaveLength(n);
  });

  it('a 4004 on the very first join stays slot_not_found (not a lost session)', async () => {
    const c = client('r', new FakeClock());
    const p = c.connect();
    const ws = FakeWebSocket.last;
    ws.serverOpen();
    ws.serverSend({ t: 'err', code: 'slot_not_found' });
    ws.serverClose(4004);
    await expect(p).rejects.toMatchObject({ code: 'slot_not_found' });
  });
});

describe('openSealedSig: replay and forged sequence numbers', () => {
  const key = new Uint8Array(32).fill(7);
  const slotId = new Uint8Array(16).fill(1);
  const o = () => ({ key, slotId, dirTag: 1 as const, guard: new SeqGuard() });

  it('opens in order, rejects a replayed d with replay', async () => {
    const ctx = o();
    const d0 = await sealSig(key, slotId, 1, 0n, { type: 'allow' });
    const d1 = await sealSig(key, slotId, 1, 1n, { type: 'allow' });
    await expect(openSealedSig(ctx, d0)).resolves.toEqual({ type: 'allow' });
    await expect(openSealedSig(ctx, d1)).resolves.toEqual({ type: 'allow' });
    await expect(openSealedSig(ctx, d0)).rejects.toMatchObject({ code: 'replay' });
  });

  it('a forged frame with a huge seq fails auth and does not advance the guard', async () => {
    // Own key array: the dev nonce spy (crypto.md 10) is keyed by array identity and the first test already sealed (key, dir 1, seq 0).
    const key2 = new Uint8Array(32).fill(7);
    const ctx = { ...o(), key: key2 };
    const wrongKey = new Uint8Array(32).fill(9);
    const forged = await sealSig(wrongKey, slotId, 1, 1n << 60n, { type: 'allow' });
    await expect(openSealedSig(ctx, forged)).rejects.toBeInstanceOf(ProtocolError);
    const d0 = await sealSig(key2, slotId, 1, 0n, { type: 'allow' });
    await expect(openSealedSig(ctx, d0)).resolves.toEqual({ type: 'allow' });
  });

  it('a plain (kind 0) payload is not accepted as sealed', async () => {
    const ctx = o();
    const plain = 'AHsidHlwZSI6ImhlbGxvIn0'; // b64u(0x00 || '{"type":"hello"}')
    await expect(openSealedSig(ctx, plain)).rejects.toMatchObject({ code: 'bad_kind' });
  });
});
