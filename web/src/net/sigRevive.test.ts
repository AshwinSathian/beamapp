// FIX-SIG-RECOVERY: signalling comes back after the client's rejoin schedule is spent, while the transfer lives.
import { describe, expect, it } from 'vitest';
import { reviving, type Sig } from './sigRevive';
import { FakeClock } from '../engine/testing/loopback';
import { AppError } from '../flows/errors';

class FakeSig implements Sig {
  static all: FakeSig[] = [];
  sent: string[] = [];
  byes = 0;
  connects = 0;
  msg: (d: string) => void = () => undefined;
  peer: (p: boolean) => void = () => undefined;
  closed: (c: number, r: string) => void = () => undefined;
  result: Promise<{ peerPresent: boolean }> = Promise.resolve({ peerPresent: true });
  constructor() {
    FakeSig.all.push(this);
  }
  connect() {
    this.connects++;
    return this.result;
  }
  send(d: string) {
    this.sent.push(d);
  }
  markActive() {}
  bye() {
    this.byes++;
  }
  onMessage(cb: (d: string) => void) {
    this.msg = cb;
  }
  onPeer(cb: (p: boolean) => void) {
    this.peer = cb;
  }
  onClosed(cb: (c: number, r: string) => void) {
    this.closed = cb;
  }
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function rig(alive: { v: boolean }) {
  FakeSig.all = [];
  const clock = new FakeClock();
  const s = reviving(
    () => new FakeSig(),
    () => alive.v,
    clock,
  );
  const got = { msgs: [] as string[], peers: [] as boolean[], closed: [] as [number, string][] };
  s.onMessage((d) => got.msgs.push(d));
  s.onPeer((p) => got.peers.push(p));
  s.onClosed((c, r) => got.closed.push([c, r]));
  return { s, clock, got };
}

describe('reviving signalling', () => {
  it('a network give-up while alive opens a new client; queued sends and later messages flow through it', async () => {
    const { s, clock, got } = rig({ v: true });
    await s.connect();
    FakeSig.all[0]!.closed(1006, '');
    expect(got.closed).toEqual([]);
    s.send('offer');
    expect(FakeSig.all).toHaveLength(2);
    expect(FakeSig.all[1]!.sent).toEqual(['offer']);
    FakeSig.all[1]!.result = Promise.resolve({ peerPresent: true });
    clock.advance(4000);
    await flush();
    expect(FakeSig.all[1]!.connects).toBe(1);
    expect(got.peers).toEqual([true]);
    FakeSig.all[1]!.msg('answer');
    FakeSig.all[0]!.msg('stale');
    expect(got.msgs).toEqual(['answer']);
  });

  it('keeps trying while the host is unreachable, and stops once keepAlive fails', async () => {
    const alive = { v: true };
    const { s, clock, got } = rig(alive);
    await s.connect();
    FakeSig.all[0]!.closed(1006, '');
    FakeSig.all[1]!.result = Promise.reject(new AppError('host_offline'));
    clock.advance(4000);
    await flush();
    expect(FakeSig.all).toHaveLength(3);
    alive.v = false;
    FakeSig.all[2]!.result = Promise.reject(new AppError('host_offline'));
    clock.advance(4000);
    await flush();
    expect(FakeSig.all).toHaveLength(3);
    expect(got.closed).toEqual([[1006, '']]);
  });

  it('role_taken from a server still holding the dead socket is retried, then gives up after the window', async () => {
    const { s, clock, got } = rig({ v: true });
    await s.connect();
    FakeSig.all[0]!.closed(1006, '');
    for (let i = 1; FakeSig.all.length === i + 1 && i < 30; i++) {
      FakeSig.all[i]!.result = Promise.reject(new AppError('already_claimed'));
      clock.advance(4000);
      await flush();
    }
    expect(FakeSig.all.length).toBeGreaterThan(5); // kept trying across the server's ping + pong timeout
    expect(got.closed).toEqual([[1006, '']]); // and stopped once the window passed
  });

  it('slot_not_found on a revival ends as session_lost', async () => {
    const { s, clock, got } = rig({ v: true });
    await s.connect();
    FakeSig.all[0]!.closed(1006, '');
    FakeSig.all[1]!.result = Promise.reject(new AppError('slot_not_found'));
    clock.advance(4000);
    await flush();
    expect(got.closed).toEqual([[4004, 'session_lost']]);
  });

  it.each([
    [4004, 'session_lost'],
    [1000, 'replaced'],
    [1000, 'slot_closed'],
    [4001, ''],
  ])('a fatal close (%i %s) passes through without a new client', async (code, reason) => {
    const { s, got } = rig({ v: true });
    await s.connect();
    FakeSig.all[0]!.closed(code, reason);
    expect(FakeSig.all).toHaveLength(1);
    expect(got.closed).toEqual([[code, reason]]);
  });

  it('a give-up when not alive passes through', async () => {
    const { s, got } = rig({ v: false });
    await s.connect();
    FakeSig.all[0]!.closed(1006, '');
    expect(FakeSig.all).toHaveLength(1);
    expect(got.closed).toEqual([[1006, '']]);
  });

  it('bye during a pending revival cancels it and says bye on the current client', async () => {
    const { s, clock } = rig({ v: true });
    await s.connect();
    FakeSig.all[0]!.closed(1006, '');
    s.bye('cancel');
    clock.advance(4000);
    await flush();
    expect(FakeSig.all[1]!.connects).toBe(0);
    expect(FakeSig.all[1]!.byes).toBe(1);
  });
});
