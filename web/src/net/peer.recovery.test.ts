// FIX-PEER-RECOVERY: PeerLink keeps a working or recoverable connection alive (audit N1, N3, N4).
import { describe, expect, it } from 'vitest';
import { PeerLink, type IceServerInit } from './peer';
import { FakeClock } from '../engine/testing/loopback';
import { AppError } from '../flows/errors';
import { P } from '../engine/params';

class FakeDC {
  readyState = 'open';
  binaryType = '';
  bufferedAmountLowThreshold = 0;
  addEventListener(_t: string, cb: () => void) {
    queueMicrotask(cb);
  }
  close() {
    this.readyState = 'closed';
  }
}

let certSeq = 0;

class FakePC {
  static all: FakePC[] = [];
  sctp = { maxMessageSize: 262144 };
  iceConnectionState = 'new';
  signalingState = 'stable';
  oniceconnectionstatechange: (() => void) | null = null;
  onicecandidate: unknown = null;
  ondatachannel: unknown = null;
  calls: string[] = [];
  readonly fp = `sha-256 F${certSeq++}`;
  constructor() {
    FakePC.all.push(this);
  }
  createDataChannel() {
    return new FakeDC();
  }
  createOffer() {
    return Promise.resolve({ type: 'offer', sdp: `v=0\r\na=fingerprint:${this.fp}\r\n` });
  }
  setLocalDescription(d: { type: string }) {
    this.calls.push(`local:${d.type}`);
    if (d.type === 'offer') this.signalingState = 'have-local-offer';
    return Promise.resolve();
  }
  setRemoteDescription(d: { type: string; sdp: string }) {
    if (d.type === 'answer' && this.signalingState !== 'have-local-offer')
      return Promise.reject(new DOMException('InvalidStateError'));
    this.calls.push(`remote:${d.type}:${d.sdp}`);
    this.signalingState = 'stable';
    return Promise.resolve();
  }
  addIceCandidate() {
    return Promise.resolve();
  }
  setConfiguration() {
    this.calls.push('setConfiguration');
  }
  restartIce() {
    this.calls.push('restartIce');
  }
  getStats() {
    return Promise.resolve(new Map());
  }
  close() {
    this.calls.push('close');
  }
  ice(s: string) {
    this.iceConnectionState = s;
    this.oniceconnectionstatechange?.();
  }
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

const answer = (fp: string) => ({
  type: 'sdp' as const,
  sdp: { type: 'answer' as const, sdp: `v=0\r\na=fingerprint:${fp}\r\n` },
});

function rig(turn: () => Promise<IceServerInit[]>) {
  FakePC.all = [];
  const clock = new FakeClock();
  const l = new PeerLink({
    role: 's',
    sendSignal: () => undefined,
    fetchTurn: turn,
    clock,
    RTCPeerConnection: FakePC as unknown as typeof RTCPeerConnection,
  });
  const errs: AppError[] = [];
  l.onError((e) => errs.push(e as AppError));
  return { l, clock, errs };
}

const relayOff = () => Promise.reject(new AppError('connect_failed_relay_off'));

describe('PeerLink recovery', () => {
  it('a TURN failure while ICE is still checking does not end a connection that may yet succeed', async () => {
    const { l, clock, errs } = rig(relayOff);
    await l.start();
    await l.handleSignal(answer('sha-256 R0'));
    const pc = FakePC.all[0]!;
    pc.ice('checking');
    clock.advance(P.transfer.turnFallbackAfterMs);
    await flush();
    expect(errs).toEqual([]);
    pc.ice('connected');
    await flush();
    expect(errs).toEqual([]);
    l.close();
  });

  it('the stored TURN failure is reported once ICE fails before the channel ever opened', async () => {
    const { l, clock, errs } = rig(relayOff);
    await l.start();
    await l.handleSignal(answer('sha-256 R0'));
    const pc = FakePC.all[0]!;
    pc.ice('checking');
    clock.advance(P.transfer.turnFallbackAfterMs);
    await flush();
    pc.ice('failed');
    await flush();
    expect(errs.map((e) => e.code)).toEqual(['connect_failed_relay_off']);
  });

  it('mid-transfer: ICE failed and TURN refused, the sender still restarts and then rebuilds on STUN', async () => {
    const { l, errs } = rig(relayOff);
    const rebuilt: unknown[] = [];
    l.onRebuilt((dc) => rebuilt.push(dc));
    await l.start();
    await l.handleSignal(answer('sha-256 R0'));
    await l.channel;
    const pc = FakePC.all[0]!;
    pc.ice('connected');
    pc.ice('failed');
    await flush();
    expect(errs).toEqual([]);
    expect(pc.calls).toContain('restartIce');
    pc.ice('failed');
    await flush();
    expect(FakePC.all).toHaveLength(2);
    expect(errs).toEqual([]);
    await flush();
    expect(rebuilt).toHaveLength(1);
    l.close();
  });

  it('a rebuilt connection that fails again is rebuilt again (no dead end after the first rebuild)', async () => {
    const { l } = rig(() => Promise.resolve([]));
    await l.start();
    await l.handleSignal(answer('sha-256 R0'));
    await l.channel;
    FakePC.all[0]!.ice('failed'); // relay + restart
    await flush();
    FakePC.all[0]!.ice('failed'); // rebuild
    await flush();
    expect(FakePC.all).toHaveLength(2);
    await l.handleSignal(answer('sha-256 R1'));
    FakePC.all[1]!.ice('failed');
    await flush();
    expect(FakePC.all).toHaveLength(3);
    l.close();
  });

  it('after a rebuild, a late answer from the previous connection is dropped and the fresh one applies', async () => {
    const { l, errs } = rig(() => Promise.resolve([]));
    await l.start();
    await l.handleSignal(answer('sha-256 R0'));
    await l.channel;
    FakePC.all[0]!.ice('failed');
    await flush();
    FakePC.all[0]!.ice('failed');
    await flush();
    const pc2 = FakePC.all[1]!;
    await l.handleSignal(answer('sha-256 R0')); // answers the old connection's restart offer
    expect(pc2.calls.some((c) => c.startsWith('remote:'))).toBe(false);
    await l.handleSignal(answer('sha-256 R1'));
    expect(pc2.calls.filter((c) => c.startsWith('remote:'))).toHaveLength(1);
    expect(errs).toEqual([]);
    l.close();
  });

  it('an ICE restart on the same connection applies an answer with the unchanged remote fingerprint', async () => {
    const { l, errs } = rig(() => Promise.resolve([]));
    await l.start();
    await l.handleSignal(answer('sha-256 R0'));
    await l.channel;
    const pc = FakePC.all[0]!;
    pc.ice('failed'); // relay, then restartIce with a new offer on the same connection
    await flush();
    expect(pc.calls).toContain('restartIce');
    await l.handleSignal(answer('sha-256 R0'));
    expect(pc.calls.filter((c) => c.startsWith('remote:'))).toHaveLength(2);
    expect(errs).toEqual([]);
    l.close();
  });

  it('an answer that arrives when no offer is outstanding is ignored, not fatal', async () => {
    const { l, errs } = rig(() => Promise.resolve([]));
    await l.start();
    await l.handleSignal(answer('sha-256 R0'));
    await expect(l.handleSignal(answer('sha-256 R0'))).resolves.toBeUndefined();
    expect(errs).toEqual([]);
    l.close();
  });
});
