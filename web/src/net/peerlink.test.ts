// NET-PEER additions: PeerLink with a fake RTCPeerConnection, and the channel bridge obligations (rpc.ts header).
import { describe, expect, it } from 'vitest';
import { PeerLink, STUN_SERVERS, type IceServerInit } from './peer';
import { ChannelBridge, SENDER_DONE_GRACE_MS, sinkHandlers, type BridgeRpc } from './channelBridge';
import { FakeClock } from '../engine/testing/loopback';
import { AppError } from '../flows/errors';
import { P } from '../engine/params';
import type { SealedSigMessage } from '../engine/messages';

class FakeDC {
  readyState = 'open';
  bufferedAmount = 0;
  binaryType = '';
  bufferedAmountLowThreshold = 0;
  sent: ArrayBuffer[] = [];
  closed = false;
  onmessage: ((e: unknown) => void) | null = null;
  onbufferedamountlow: (() => void) | null = null;
  onclose: (() => void) | null = null;
  addEventListener(_t: string, cb: () => void) {
    queueMicrotask(cb);
  }
  send(b: ArrayBuffer) {
    this.sent.push(b);
    this.bufferedAmount += b.byteLength;
  }
  close() {
    this.closed = true;
    this.readyState = 'closed';
  }
}

class FakePC {
  static all: FakePC[] = [];
  config: unknown;
  sctp = { maxMessageSize: 262144 };
  iceConnectionState = 'new';
  onicecandidate: ((e: { candidate: null }) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  ondatachannel: ((e: { channel: FakeDC }) => void) | null = null;
  calls: string[] = [];
  dc = new FakeDC();
  constructor(c: unknown) {
    this.config = c;
    FakePC.all.push(this);
  }
  createDataChannel(label: string, o: unknown) {
    this.calls.push(`dc:${label}:${JSON.stringify(o)}`);
    return this.dc;
  }
  createOffer() {
    return Promise.resolve({ type: 'offer', sdp: 'v=0\r\na=fingerprint:sha-256 AA\r\n' });
  }
  createAnswer() {
    return Promise.resolve({ type: 'answer', sdp: 'v=0\r\n' });
  }
  setLocalDescription(d: { type: string }) {
    this.calls.push(`local:${d.type}`);
    return Promise.resolve();
  }
  setRemoteDescription(d: { type: string }) {
    this.calls.push(`remote:${d.type}`);
    return Promise.resolve();
  }
  addIceCandidate() {
    this.calls.push('addIce');
    return Promise.resolve();
  }
  setConfiguration(c: unknown) {
    this.config = c;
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
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function link(role: 's' | 'r', turn: () => Promise<IceServerInit[]>) {
  FakePC.all = [];
  const sent: SealedSigMessage[] = [];
  const clock = new FakeClock();
  const l = new PeerLink({
    role,
    sendSignal: (m) => sent.push(m),
    fetchTurn: turn,
    clock,
    RTCPeerConnection: FakePC as unknown as typeof RTCPeerConnection,
  });
  return { l, sent, clock };
}

describe('PeerLink', () => {
  it('no RTCPeerConnection -> webrtc_unavailable', () => {
    const make = () =>
      new PeerLink({ role: 's', sendSignal: () => undefined, fetchTurn: () => Promise.resolve([]) });
    expect(make).toThrow(expect.objectContaining({ code: 'webrtc_unavailable' }));
  });

  it('sender: STUN only, ordered "beam" channel, sealed offer; no TURN fetched while ICE is fine', async () => {
    let turns = 0;
    const { l, sent, clock } = link('s', () => {
      turns++;
      return Promise.resolve([]);
    });
    await l.start();
    const pc = FakePC.all[0]!;
    expect(pc.config).toEqual({ iceServers: STUN_SERVERS });
    expect(pc.calls).toContain('dc:beam:{"ordered":true}');
    expect(sent[0]).toMatchObject({ type: 'sdp', sdp: { type: 'offer' } });
    await l.handleSignal({ type: 'sdp', sdp: { type: 'answer', sdp: 'x' } });
    pc.ice('connected');
    clock.advance(P.transfer.turnFallbackAfterMs * 4);
    await flush();
    expect(turns).toBe(0);
    expect(sent.some((m) => m.type === 'needRelay')).toBe(false);
    l.close();
  });

  it('sender: ICE stuck -> needRelay, TURN once (port 53 dropped), setConfiguration, restart offer', async () => {
    let turns = 0;
    const { l, sent, clock } = link('s', () => {
      turns++;
      return Promise.resolve([
        { urls: ['turn:t.example:3478', 'turn:t.example:53'], username: 'u', credential: 'c' },
      ]);
    });
    await l.start();
    const pc = FakePC.all[0]!;
    await l.handleSignal({ type: 'sdp', sdp: { type: 'answer', sdp: 'x' } });
    pc.ice('checking');
    clock.advance(P.transfer.turnFallbackAfterMs);
    await flush();
    expect(sent.filter((m) => m.type === 'needRelay')).toHaveLength(1);
    expect(turns).toBe(1);
    expect(pc.config).toEqual({
      iceServers: [...STUN_SERVERS, { urls: ['turn:t.example:3478'], username: 'u', credential: 'c' }],
    });
    expect(pc.calls).toContain('restartIce');
    expect(sent.filter((m) => m.type === 'sdp')).toHaveLength(2);
    // the peer's needRelay afterwards does not fetch again
    await l.handleSignal({ type: 'needRelay' });
    expect(turns).toBe(1);
    l.close();
  });

  it('receiver: needRelay from the peer fetches TURN but does not echo or restart', async () => {
    let turns = 0;
    const { l, sent } = link('r', () => {
      turns++;
      return Promise.resolve([{ urls: 'turns:t.example:443', username: 'u', credential: 'c' }]);
    });
    await l.start();
    await l.handleSignal({ type: 'needRelay' });
    expect(turns).toBe(1);
    expect(sent.some((m) => m.type === 'needRelay')).toBe(false);
    expect(FakePC.all[0]!.calls).not.toContain('restartIce');
    l.close();
  });

  it('TURN fetch failure reaches onError with its code', async () => {
    const { l, clock } = link('s', () => Promise.reject(new AppError('connect_failed_relay_off')));
    const errs: unknown[] = [];
    l.onError((e) => errs.push(e));
    await l.start();
    await l.handleSignal({ type: 'sdp', sdp: { type: 'answer', sdp: 'x' } });
    clock.advance(P.transfer.turnFallbackAfterMs);
    await flush();
    expect((errs[0] as AppError).code).toBe('connect_failed_relay_off');
    l.close();
  });

  it('ice candidates that arrive before the remote description are held, then applied', async () => {
    const { l } = link('r', () => Promise.resolve([]));
    await l.start();
    await l.handleSignal({ type: 'ice', candidate: { candidate: 'c' } });
    expect(FakePC.all[0]!.calls).not.toContain('addIce');
    await l.handleSignal({ type: 'sdp', sdp: { type: 'offer', sdp: 'v=0\r\na=fingerprint:sha-256 AA\r\n' } });
    expect(FakePC.all[0]!.calls.filter((c) => c === 'addIce')).toHaveLength(1);
    l.close();
  });

  it('receiver rebuilds its connection for an offer with a new fingerprint', async () => {
    const { l } = link('r', () => Promise.resolve([]));
    await l.start();
    await l.handleSignal({ type: 'sdp', sdp: { type: 'offer', sdp: 'a=fingerprint:sha-256 AA\r\n' } });
    await l.handleSignal({ type: 'sdp', sdp: { type: 'offer', sdp: 'a=fingerprint:sha-256 AA\r\n' } });
    expect(FakePC.all).toHaveLength(1);
    await l.handleSignal({ type: 'sdp', sdp: { type: 'offer', sdp: 'a=fingerprint:sha-256 BB\r\n' } });
    expect(FakePC.all).toHaveLength(2);
    l.close();
  });

  it('sender: failed after a restart rebuilds and reports the new channel via onRebuilt', async () => {
    const { l } = link('s', () => Promise.resolve([]));
    const seen: unknown[] = [];
    l.onRebuilt((dc) => seen.push(dc));
    await l.start();
    const pc = FakePC.all[0]!;
    await l.handleSignal({ type: 'sdp', sdp: { type: 'answer', sdp: 'x' } });
    await l.channel;
    pc.ice('failed'); // no restart yet: asks for relay (sender restarts as part of it)
    await flush();
    expect(pc.calls).toContain('restartIce');
    pc.ice('failed');
    await flush();
    expect(FakePC.all).toHaveLength(2);
    await flush();
    expect(seen).toHaveLength(1);
    l.close();
  });
});

function bridgeRig(role: 's' | 'r') {
  const handlers: Record<string, (p: never) => void> = {};
  const calls: string[] = [];
  const events: { e: string; p: unknown }[] = [];
  let release!: () => void;
  const rpc = {
    on: (e: string, cb: (p: never) => void) => {
      handlers[e] = cb;
    },
    emit: (e: string, p: unknown) => events.push({ e, p }),
    call: (m: string) => {
      calls.push(m);
      return m === 'channelOpened'
        ? new Promise<null>((r) => {
            release = () => r(null);
          })
        : Promise.resolve(null);
    },
  } as unknown as BridgeRpc;
  const clock = new FakeClock();
  const b = new ChannelBridge({ role, rpc, clock });
  const frame = () => new ArrayBuffer(8);
  return { b, handlers, calls, events, clock, frame, release: () => release() };
}

describe('ChannelBridge', () => {
  it('drops frameOut until channelOpened resolved, emits buffered after each send, drops again after close', async () => {
    const r = bridgeRig('s');
    const dc = new FakeDC();
    const p = r.b.attach(dc as unknown as RTCDataChannel);
    r.handlers.frameOut!({ frame: r.frame() } as never);
    expect(dc.sent).toHaveLength(0);
    r.release();
    await p;
    r.handlers.frameOut!({ frame: r.frame() } as never);
    expect(dc.sent).toHaveLength(1);
    expect(r.events.filter((x) => x.e === 'buffered')).toEqual([{ e: 'buffered', p: { bytes: 8 } }]);
    dc.readyState = 'closed';
    dc.onclose?.();
    expect(r.events.some((x) => x.e === 'channelClosed')).toBe(true);
    r.handlers.frameOut!({ frame: r.frame() } as never);
    expect(dc.sent).toHaveLength(1);
    // next channel: still dropped until its channelOpened resolves
    const dc2 = new FakeDC();
    const p2 = r.b.attach(dc2 as unknown as RTCDataChannel);
    r.handlers.frameOut!({ frame: r.frame() } as never);
    expect(dc2.sent).toHaveLength(0);
    r.release();
    await p2;
    r.handlers.frameOut!({ frame: r.frame() } as never);
    expect(dc2.sent).toHaveLength(1);
  });

  it('forwards inbound frames and drain', async () => {
    const r = bridgeRig('r');
    const dc = new FakeDC();
    const p = r.b.attach(dc as unknown as RTCDataChannel);
    r.release();
    await p;
    dc.onmessage?.({ data: new ArrayBuffer(4) });
    dc.bufferedAmount = 5;
    dc.onbufferedamountlow?.();
    expect(r.events.map((x) => x.e)).toEqual(['frameIn', 'buffered', 'drain']);
  });

  it('receiver: done closes the channel and nothing is sent afterwards', async () => {
    const r = bridgeRig('r');
    const dc = new FakeDC();
    const p = r.b.attach(dc as unknown as RTCDataChannel);
    r.release();
    await p;
    r.handlers.done!({} as never);
    expect(dc.closed).toBe(true);
    r.handlers.frameOut!({ frame: r.frame() } as never);
    expect(dc.sent).toHaveLength(0);
    expect(r.calls).not.toContain('cancel');
  });

  it('sender: done keeps the channel and relays; cancel when the receiver closes', async () => {
    const r = bridgeRig('s');
    const dc = new FakeDC();
    const p = r.b.attach(dc as unknown as RTCDataChannel);
    r.release();
    await p;
    r.handlers.done!({} as never);
    expect(dc.closed).toBe(false);
    r.handlers.frameOut!({ frame: r.frame() } as never); // the sealed done frame
    expect(dc.sent).toHaveLength(1);
    expect(r.calls).not.toContain('cancel');
    dc.readyState = 'closed';
    dc.onclose?.();
    expect(r.calls).toContain('cancel');
    r.clock.advance(SENDER_DONE_GRACE_MS * 2);
    expect(r.calls.filter((c) => c === 'cancel')).toHaveLength(1);
  });

  it('sender: done and a receiver that never closes -> cancel after the grace timeout', async () => {
    const r = bridgeRig('s');
    const dc = new FakeDC();
    const p = r.b.attach(dc as unknown as RTCDataChannel);
    r.release();
    await p;
    r.handlers.done!({} as never);
    r.clock.advance(SENDER_DONE_GRACE_MS - 1);
    expect(r.calls).not.toContain('cancel');
    r.clock.advance(1);
    expect(r.calls).toContain('cancel');
    expect(dc.closed).toBe(true);
  });

  it('error closes the channel on either side', async () => {
    const r = bridgeRig('s');
    const dc = new FakeDC();
    const p = r.b.attach(dc as unknown as RTCDataChannel);
    r.release();
    await p;
    r.handlers.error!({ kind: 'protocol', code: 'gap' } as never);
    expect(dc.closed).toBe(true);
    expect(r.calls).not.toContain('cancel');
  });
});

describe('sinkHandlers', () => {
  it('writes a view of the buffer and never reads data afterwards (detached buffer is fine)', async () => {
    const got: number[] = [];
    const h = sinkHandlers(() =>
      Promise.resolve({
        write: (_o, d) => {
          got.push(d.length);
          structuredClone(d.buffer, { transfer: [d.buffer] }); // detaches, as a transferring sink does
          return Promise.resolve();
        },
        close: () => Promise.resolve(),
        abort: () => Promise.resolve(),
      }),
    );
    await h.sinkOpen({ fileIdx: 0, segments: ['a'], size: 3 });
    await expect(h.sinkWrite({ fileIdx: 0, offset: 0, data: new ArrayBuffer(3) })).resolves.toBeNull();
    expect(got).toEqual([3]);
    await expect(h.sinkWrite({ fileIdx: 9, offset: 0, data: new ArrayBuffer(1) })).rejects.toThrow();
  });
});
