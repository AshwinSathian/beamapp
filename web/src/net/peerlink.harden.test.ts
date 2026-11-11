// NET-PEER hardening: remote data channel validation, error mapping, bad ICE, close semantics, bridge faults.
import { describe, expect, it } from 'vitest';
import { PeerLink } from './peer';
import { ChannelBridge, sinkHandlers, type BridgeRpc } from './channelBridge';
import { FakeClock } from '../engine/testing/loopback';
import type { SealedSigMessage } from '../engine/messages';

class DC {
  label = 'beam';
  ordered = true;
  maxRetransmits: number | null = null;
  maxPacketLifeTime: number | null = null;
  readyState = 'open';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType = '';
  closed = false;
  throwOnSend = false;
  onclose: (() => void) | null = null;
  onmessage: unknown = null;
  onbufferedamountlow: unknown = null;
  addEventListener() {}
  send() {
    if (this.throwOnSend) throw new Error('boom');
  }
  close() {
    this.closed = true;
    this.readyState = 'closed';
  }
}

class PC {
  static all: PC[] = [];
  sctp = { maxMessageSize: 262144 };
  iceConnectionState = 'new';
  ondatachannel: ((e: { channel: DC }) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onicecandidate: unknown = null;
  closes = 0;
  constructor() {
    PC.all.push(this);
  }
  setRemoteDescription() {
    return Promise.resolve();
  }
  createAnswer() {
    return Promise.resolve({ type: 'answer', sdp: 'v=0\r\n' });
  }
  setLocalDescription() {
    return Promise.resolve();
  }
  addIceCandidate(c: { candidate?: string } | null): Promise<void> {
    return c?.candidate === 'bad' ? Promise.reject(new DOMException('bad 10.0.0.1')) : Promise.resolve();
  }
  getStats() {
    return Promise.resolve(new Map());
  }
  setConfiguration() {}
  restartIce() {}
  close() {
    this.closes++;
  }
}

function rx() {
  PC.all = [];
  const sent: SealedSigMessage[] = [];
  const l = new PeerLink({
    role: 'r',
    sendSignal: (m) => sent.push(m),
    fetchTurn: () => Promise.resolve([]),
    clock: new FakeClock(),
    RTCPeerConnection: PC as unknown as typeof RTCPeerConnection,
  });
  return { l, sent };
}
const offer = (sdp = 'o=- 1 2 IN IP4 0.0.0.0\r\na=fingerprint:sha-256 AA\r\n'): SealedSigMessage => ({
  type: 'sdp',
  sdp: { type: 'offer', sdp },
});

describe('PeerLink hardening', () => {
  it('rejects a second data channel on the same connection', async () => {
    const { l } = rx();
    const errs: Error[] = [];
    l.onError((e) => errs.push(e));
    await l.start();
    const pc = PC.all[0]!;
    pc.ondatachannel!({ channel: new DC() });
    const second = new DC();
    pc.ondatachannel!({ channel: second });
    expect(second.closed).toBe(true);
    expect(errs[0]).toMatchObject({ code: 'connect_failed' });
  });

  it.each([
    ['label', (d: DC) => (d.label = 'x')],
    ['ordered', (d: DC) => (d.ordered = false)],
    ['maxRetransmits', (d: DC) => (d.maxRetransmits = 0)],
    ['maxPacketLifeTime', (d: DC) => (d.maxPacketLifeTime = 5)],
  ])('rejects a channel with a wrong %s', async (_n, mut) => {
    const { l } = rx();
    const errs: Error[] = [];
    l.onError((e) => errs.push(e));
    await l.start();
    const d = new DC();
    mut(d);
    PC.all[0]!.ondatachannel!({ channel: d });
    expect(d.closed).toBe(true);
    expect(errs[0]).toMatchObject({ code: 'connect_failed' });
  });

  it('an error raised before onError is registered is delivered on registration', async () => {
    const { l } = rx();
    await l.start();
    PC.all[0]!.ondatachannel!({ channel: Object.assign(new DC(), { label: 'x' }) });
    const errs: Error[] = [];
    l.onError((e) => errs.push(e));
    expect(errs).toHaveLength(1);
    expect(PC.all[0]!.closes).toBeGreaterThan(0);
  });

  it('a bad ICE candidate does not abort the answer; handleSignal errors are AppErrors', async () => {
    const { l, sent } = rx();
    await l.start();
    await l.handleSignal({ type: 'ice', candidate: { candidate: 'bad' } });
    await l.handleSignal(offer());
    await l.handleSignal({ type: 'ice', candidate: { candidate: 'bad' } });
    expect(sent.some((m) => m.type === 'sdp' && m.sdp.type === 'answer')).toBe(true);
    PC.all[0]!.setRemoteDescription = () => Promise.reject(new DOMException('a=candidate 10.0.0.1'));
    const e = await l.handleSignal(offer('a=fingerprint:sha-256 AA\r\n')).catch((x: unknown) => x);
    expect(e).toMatchObject({ code: 'connect_failed', name: 'AppError' });
    expect((e as Error).message).not.toContain('10.0.0.1');
  });

  it('close rejects the channel promise and silences onPath', async () => {
    const { l } = rx();
    const paths: string[] = [];
    l.onPath((p) => paths.push(p));
    await l.start();
    l.close();
    await expect(l.channel).rejects.toMatchObject({ code: 'connect_failed' });
    expect(paths).toEqual([]);
  });

  it('rebuilds when only the o= session id changes', async () => {
    const { l } = rx();
    await l.start();
    await l.handleSignal(offer('o=- 1 2 IN IP4 0.0.0.0\r\na=fingerprint:sha-256 AA\r\n'));
    await l.handleSignal(offer('o=- 1 3 IN IP4 0.0.0.0\r\na=fingerprint:sha-256 AA\r\n'));
    expect(PC.all).toHaveLength(1);
    await l.handleSignal(offer('o=- 9 3 IN IP4 0.0.0.0\r\na=fingerprint:sha-256 AA\r\n'));
    expect(PC.all).toHaveLength(2);
  });
});

describe('bridge hardening', () => {
  it('a throwing dc.send closes the channel (resume path)', async () => {
    const events: string[] = [];
    let frameOut!: (p: { frame: ArrayBuffer }) => void;
    const rpc = {
      on: (e: string, cb: never) => {
        if (e === 'frameOut') frameOut = cb;
      },
      emit: (e: string) => events.push(e),
      call: () => Promise.resolve(null),
    } as unknown as BridgeRpc;
    const b = new ChannelBridge({ role: 's', rpc, clock: new FakeClock() });
    const dc = new DC();
    dc.throwOnSend = true;
    await b.attach(dc as unknown as RTCDataChannel);
    frameOut({ frame: new ArrayBuffer(4) });
    expect(dc.closed).toBe(true);
    expect(events).not.toContain('buffered');
  });

  it('rejects a duplicate sinkOpen and allows reopen after close', async () => {
    const sink = {
      write: () => Promise.resolve(),
      close: () => Promise.resolve(),
      abort: () => Promise.resolve(),
    };
    const h = sinkHandlers(() => Promise.resolve(sink));
    await h.sinkOpen({ fileIdx: 0, segments: ['a'], size: 1 });
    await expect(h.sinkOpen({ fileIdx: 0, segments: ['a'], size: 1 })).rejects.toThrow();
    await h.sinkClose({ fileIdx: 0 });
    await expect(h.sinkOpen({ fileIdx: 0, segments: ['a'], size: 1 })).resolves.toBeNull();
    await h.sinkAbort({ fileIdx: 0 });
    await expect(h.sinkWrite({ fileIdx: 0, offset: 0, data: new ArrayBuffer(1) })).rejects.toThrow();
  });
});
