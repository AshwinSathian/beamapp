// Contract tests for the receiver reducer (FLOW-RECEIVER). The header of receiver.ts is the rule set under test.
import { describe, expect, it } from 'vitest';
import {
  RECEIVER_PHASES,
  initialReceiverEffects,
  initialReceiverState,
  receiverReducer,
  receiverStage,
  type ManifestSummary,
  type ReceiverEvent,
  type ReceiverPhase,
  type ReceiverState,
} from './receiver';

const SLOT = 'S'.repeat(22);
const summary: ManifestSummary = {
  fileCount: 2,
  dirCount: 0,
  totalBytes: 100,
  maxFileBytes: 60,
  sink: { kind: 'fsa-dir' },
};

const PATH: [ReceiverPhase, ReceiverEvent][] = [
  ['claiming', { type: 'receive' }],
  ['handshaking', { type: 'claimed', receiverToken: 'R'.repeat(22) }],
  ['waitingAllow', { type: 'peerInfo', label: 'Safari on iPhone', sas: ['a', 'b', 'c', 'd', 'e'] }],
  ['connecting', { type: 'allowed' }],
  ['reviewing', { type: 'manifest', summary }],
  ['choosingDestination', { type: 'save', verify: true }],
  ['receiving', { type: 'destinationReady' }],
];

const fresh = () => initialReceiverState({ slotId: SLOT, linkValid: true, inAppBrowser: false });

function at(phase: ReceiverPhase): ReceiverState {
  let s = fresh();
  if (phase === 'landing') return s;
  for (const [p, e] of PATH) {
    s = receiverReducer(s, e).state;
    if (p === phase) return s;
  }
  throw new Error(`no path to ${phase}`);
}
const step = (s: ReceiverState, e: ReceiverEvent) => receiverReducer(s, e);

describe('initial state', () => {
  it('landing when the link is valid', () => {
    expect(fresh()).toEqual({
      phase: 'landing',
      slotId: SLOT,
      receiverToken: null,
      peer: null,
      path: null,
      manifest: null,
      text: null,
      verify: false,
      progress: { writtenBytes: 0, totalBytes: 0 },
      doneFiles: [],
      failedFiles: [],
      verified: {},
      notice: null,
      error: null,
    });
  });
  it('failed(link_invalid) when the fragment did not decode', () => {
    const s = initialReceiverState({ slotId: SLOT, linkValid: false, inAppBrowser: false });
    expect(s.phase).toBe('failed');
    expect(s.error).toBe('link_invalid');
  });
  it('failed(in_app_browser) in an in-app browser (checked after link validity)', () => {
    expect(initialReceiverState({ slotId: SLOT, linkValid: true, inAppBrowser: true }).error).toBe(
      'in_app_browser',
    );
    expect(initialReceiverState({ slotId: SLOT, linkValid: false, inAppBrowser: true }).error).toBe(
      'link_invalid',
    );
  });
});

describe('initial state: WebRTC and restoring the link', () => {
  const init = (o: { linkValid?: boolean; inAppBrowser?: boolean; webrtcAvailable?: boolean }) =>
    initialReceiverState({
      slotId: SLOT,
      linkValid: o.linkValid ?? true,
      inAppBrowser: o.inAppBrowser ?? false,
      ...(o.webrtcAvailable === undefined ? {} : { webrtcAvailable: o.webrtcAvailable }),
    });

  it('failed(webrtc_unavailable) when RTCPeerConnection is unavailable (after link and in-app checks)', () => {
    expect(init({ webrtcAvailable: false }).error).toBe('webrtc_unavailable');
    expect(init({ webrtcAvailable: false, inAppBrowser: true }).error).toBe('in_app_browser');
    expect(init({ webrtcAvailable: false, linkValid: false }).error).toBe('link_invalid');
    expect(init({}).phase).toBe('landing');
  });

  it.each([
    [{ inAppBrowser: true }, [{ type: 'restoreLink' }]],
    [{ webrtcAvailable: false }, [{ type: 'restoreLink' }]],
    [{ linkValid: false }, []],
    [{}, []],
  ])('initialReceiverEffects %j', (o, want) => {
    expect(initialReceiverEffects(init(o))).toEqual(want);
  });
});

describe('happy path', () => {
  it('walks every phase with the right effects', () => {
    let s = fresh();
    const fx: unknown[][] = [];
    for (const [p, e] of PATH) {
      const r = step(s, e);
      expect(r.state.phase).toBe(p);
      fx.push(r.effects);
      s = r.state;
    }
    expect(fx).toEqual([
      [{ type: 'claim' }],
      [{ type: 'connectSignalling' }],
      [],
      [],
      [],
      [{ type: 'pickDestination', sink: 'fsa-dir' }],
      [{ type: 'accept', verify: true }, { type: 'acquireWakeLock' }],
    ]);
    expect(s.receiverToken).toBe('R'.repeat(22));
    expect(s.peer).toEqual({ label: 'Safari on iPhone', sas: ['a', 'b', 'c', 'd', 'e'] });
    expect(s.manifest).toEqual(summary);
    expect(s.verify).toBe(true);
  });

  it('receiving: progress, fileDone, fileFailed, verified accumulate', () => {
    let s = at('receiving');
    s = step(s, { type: 'progress', writtenBytes: 40, totalBytes: 100 }).state;
    s = step(s, { type: 'fileDone', fileIdx: 0 }).state;
    s = step(s, { type: 'fileFailed', fileIdx: 1, reason: 'write_failed' }).state;
    s = step(s, { type: 'verified', fileIdx: 0, ok: true }).state;
    expect(s.progress).toEqual({ writtenBytes: 40, totalBytes: 100 });
    expect(s.doneFiles).toEqual([0]);
    expect(s.failedFiles).toEqual([{ fileIdx: 1, reason: 'write_failed' }]);
    expect(s.verified).toEqual({ 0: true });
  });

  it('done -> done [releaseWakeLock, bye(done)]; verified still accepted after done', () => {
    const r = step(at('receiving'), { type: 'done' });
    expect(r.state.phase).toBe('done');
    expect(r.effects).toEqual([{ type: 'releaseWakeLock' }, { type: 'bye', reason: 'done' }]);
    expect(step(r.state, { type: 'verified', fileIdx: 1, ok: false }).state.verified).toEqual({ 1: false });
  });

  it('text-only: text then done from connecting', () => {
    let s = at('connecting');
    s = step(s, {
      type: 'manifest',
      summary: { ...summary, fileCount: 0, totalBytes: 0, maxFileBytes: 0 },
    }).state;
    expect(s.phase).toBe('connecting');
    s = step(s, { type: 'text', body: 'hi' }).state;
    expect(s.text).toBe('hi');
    const r = step(s, { type: 'done' });
    expect(r.state.phase).toBe('done');
    expect(r.effects).toEqual([{ type: 'bye', reason: 'done' }]);
  });

  it('connected stores the path without leaving connecting', () => {
    const s = step(at('connecting'), { type: 'connected', path: 'relayed' }).state;
    expect(s.phase).toBe('connecting');
    expect(s.path).toBe('relayed');
  });
});

describe('manifest with a refused sink', () => {
  it.each([['in_app_browser' as const], ['too_large_for_browser' as const]])('%s -> failed', (reason) => {
    const r = step(at('connecting'), {
      type: 'manifest',
      summary: { ...summary, sink: { kind: 'refuse', reason } },
    });
    expect(r.state.phase).toBe('failed');
    expect(r.state.error).toBe(reason);
    expect(r.effects).toEqual([{ type: 'cancelTransfer' }, { type: 'bye', reason: 'error' }]);
  });
});

describe('destination choice', () => {
  it('pickerCancelled returns to reviewing without an error', () => {
    const r = step(at('choosingDestination'), { type: 'pickerCancelled' });
    expect(r.state.phase).toBe('reviewing');
    expect(r.state.error).toBeNull();
    expect(r.effects).toEqual([]);
  });
  it('folderBlocked returns to reviewing with a notice', () => {
    const s = step(at('choosingDestination'), { type: 'folderBlocked' }).state;
    expect(s.phase).toBe('reviewing');
    expect(s.notice).toBe('folder_blocked');
  });
  it('save clears a previous notice', () => {
    const s = step(at('choosingDestination'), { type: 'folderBlocked' }).state;
    expect(step(s, { type: 'save', verify: false }).state.notice).toBeNull();
  });
  it('decline -> declined [declineTransfer, bye(cancel)]', () => {
    const r = step(at('reviewing'), { type: 'decline' });
    expect(r.state.phase).toBe('declined');
    expect(r.effects).toEqual([{ type: 'declineTransfer' }, { type: 'bye', reason: 'cancel' }]);
  });
});

describe('sender denied', () => {
  it('-> failed(sender_declined) [bye(error)]', () => {
    const r = step(at('waitingAllow'), { type: 'denied' });
    expect(r.state.error).toBe('sender_declined');
    expect(r.effects).toEqual([{ type: 'bye', reason: 'error' }]);
  });
});

describe('failures and cancel', () => {
  const ACTIVE: ReceiverPhase[] = [
    'claiming',
    'handshaking',
    'waitingAllow',
    'connecting',
    'reviewing',
    'choosingDestination',
    'receiving',
  ];
  const DATA: ReceiverPhase[] = ['connecting', 'reviewing', 'choosingDestination', 'receiving'];
  function expected(from: ReceiverPhase, terminal: 'failed' | 'cancelled') {
    const fx: object[] = [];
    if (DATA.includes(from)) fx.push({ type: 'cancelTransfer' });
    if (from === 'receiving') fx.push({ type: 'releaseWakeLock' });
    if (from !== 'claiming') fx.push({ type: 'bye', reason: terminal === 'failed' ? 'error' : 'cancel' });
    return fx;
  }
  for (const from of ACTIVE) {
    it(`error in ${from}`, () => {
      const r = step(at(from), { type: 'error', code: 'slot_expired' });
      expect(r.state.phase).toBe('failed');
      expect(r.state.error).toBe('slot_expired');
      expect(r.effects).toEqual(expected(from, 'failed'));
    });
    it(`peerLeft in ${from}`, () =>
      expect(step(at(from), { type: 'peerLeft' }).state.error).toBe('peer_left'));
    it(`peerCancelled in ${from}`, () =>
      expect(step(at(from), { type: 'peerCancelled' }).state.error).toBe('cancelled_by_peer'));
    it(`cancel in ${from}`, () => {
      const r = step(at(from), { type: 'cancel' });
      expect(r.state.phase).toBe('cancelled');
      expect(r.effects).toEqual(expected(from, 'cancelled'));
    });
  }
});

describe('illegal events are ignored (same object, no effects)', () => {
  const ALL: ReceiverEvent[] = [
    { type: 'receive' },
    { type: 'claimed', receiverToken: 'x' },
    { type: 'peerInfo', label: 'x', sas: [] },
    { type: 'allowed' },
    { type: 'denied' },
    { type: 'connected', path: 'direct' },
    { type: 'path', path: 'direct' },
    { type: 'manifest', summary },
    { type: 'text', body: 'x' },
    { type: 'save', verify: false },
    { type: 'destinationReady' },
    { type: 'pickerCancelled' },
    { type: 'folderBlocked' },
    { type: 'decline' },
    { type: 'progress', writtenBytes: 1, totalBytes: 1 },
    { type: 'fileDone', fileIdx: 0 },
    { type: 'fileFailed', fileIdx: 0, reason: 'changed' },
    { type: 'verified', fileIdx: 0, ok: true },
    { type: 'done' },
    { type: 'peerLeft' },
    { type: 'peerCancelled' },
    { type: 'error', code: 'unexpected' },
    { type: 'cancel' },
  ];
  const FAIL = ['error', 'peerLeft', 'peerCancelled', 'cancel'] as const;
  const LIVE = ['text', 'path'] as const;
  const LEGAL: Record<string, ReceiverEvent['type'][]> = {
    landing: ['receive'],
    claiming: ['claimed', ...FAIL],
    handshaking: ['peerInfo', ...FAIL],
    waitingAllow: ['allowed', 'denied', ...FAIL],
    connecting: ['connected', 'manifest', ...LIVE, ...FAIL],
    reviewing: ['save', 'decline', ...LIVE, ...FAIL],
    choosingDestination: ['destinationReady', 'pickerCancelled', 'folderBlocked', ...LIVE, ...FAIL],
    receiving: ['progress', 'fileDone', 'fileFailed', 'verified', 'done', ...LIVE, ...FAIL],
  };
  for (const [phase, legal] of Object.entries(LEGAL)) {
    for (const e of ALL.filter((x) => !legal.includes(x.type))) {
      it(`${phase} ignores ${e.type}`, () => {
        const s = at(phase as ReceiverPhase);
        const r = step(s, e);
        expect(r.state).toBe(s);
        expect(r.effects).toEqual([]);
      });
    }
  }
  it('done ignores everything except verified', () => {
    const s = step(at('receiving'), { type: 'done' }).state;
    for (const e of ALL.filter((x) => x.type !== 'verified')) expect(step(s, e).state).toBe(s);
  });
});

describe('receiverStage (screens.md 1)', () => {
  const want: Record<ReceiverPhase, string | null> = {
    landing: null,
    claiming: null,
    handshaking: 'waiting',
    waitingAllow: 'waiting',
    connecting: 'connecting',
    reviewing: 'waiting',
    choosingDestination: 'waiting',
    receiving: 'receiving',
    done: 'done',
    failed: null,
    declined: null,
    cancelled: null,
  };
  for (const p of RECEIVER_PHASES) it(p, () => expect(receiverStage(p)).toBe(want[p]));
});
