// Contract tests for the sender reducer (FLOW-SENDER). The header of sender.ts is the rule set under test.
import { describe, expect, it } from 'vitest';
import {
  SENDER_PHASES,
  initialSenderState,
  senderReducer,
  senderStage,
  type SenderEvent,
  type SenderPhase,
  type SenderState,
} from './sender';

const item = { path: 'a.txt', kind: 'file' as const, size: 10 };
const slot = { slotId: 'S'.repeat(22), senderToken: 'T'.repeat(22), link: 'https://x/r/S#k', expiresAt: 1 };

/** Events that walk the happy path; reaching phase P means applying the prefix up to P. */
const PATH: [SenderPhase, SenderEvent][] = [
  ['pick', { type: 'pick', items: [item] }],
  ['creating', { type: 'share' }],
  ['sharing', { type: 'slotCreated', ...slot }],
  ['handshaking', { type: 'peerJoined' }],
  ['allowPrompt', { type: 'peerInfo', label: 'Chrome on macOS', sas: ['🍎', '🍌', '🍒', '🍇', '🍉'] }],
  ['connecting', { type: 'allow' }],
  ['offering', { type: 'connected', path: 'direct' }],
  ['sending', { type: 'accepted' }],
];

function at(phase: SenderPhase): SenderState {
  let s = initialSenderState();
  for (const [p, e] of PATH) {
    s = senderReducer(s, e).state;
    if (p === phase) return s;
  }
  throw new Error(`no path to ${phase}`);
}

const step = (s: SenderState, e: SenderEvent) => senderReducer(s, e);

describe('initial state', () => {
  it('is an empty pick', () => {
    expect(initialSenderState()).toEqual({
      phase: 'pick',
      items: [],
      text: null,
      slot: null,
      peer: null,
      path: null,
      progress: { sentBytes: 0, ackedBytes: 0, totalBytes: 0 },
      failedFiles: [],
      error: null,
    });
  });
});

describe('happy path', () => {
  it('walks every phase in order with the right effects', () => {
    let s = initialSenderState();
    const effects: string[][] = [];
    for (const [p, e] of PATH) {
      const r = step(s, e);
      expect(r.state.phase).toBe(p);
      effects.push(r.effects.map((x) => x.type));
      s = r.state;
    }
    expect(effects).toEqual([
      [],
      ['createSlot'],
      ['connectSignalling'],
      [],
      [],
      ['sendAllow', 'startPeer'],
      ['startTransfer'],
      ['acquireWakeLock'],
    ]);
    expect(s.slot).toEqual(slot);
    expect(s.peer).toEqual({ label: 'Chrome on macOS', sas: ['🍎', '🍌', '🍒', '🍇', '🍉'] });
    expect(s.path).toBe('direct');
  });

  it('done without failures -> done [releaseWakeLock, bye(done)]', () => {
    const r = step(at('sending'), { type: 'done' });
    expect(r.state.phase).toBe('done');
    expect(r.effects).toEqual([{ type: 'releaseWakeLock' }, { type: 'bye', reason: 'done' }]);
  });

  it('done after a file failed -> partial', () => {
    const s = step(at('sending'), { type: 'fileFailed', fileIdx: 2, reason: 'changed' }).state;
    expect(s.failedFiles).toEqual([{ fileIdx: 2, reason: 'changed' }]);
    const r = step(s, { type: 'done' });
    expect(r.state.phase).toBe('partial');
    expect(r.effects).toEqual([{ type: 'releaseWakeLock' }, { type: 'bye', reason: 'done' }]);
  });

  it('text-only send completes from offering', () => {
    let s = step(initialSenderState(), { type: 'pick', items: [], text: 'hello' }).state;
    expect(s.text).toBe('hello');
    for (const e of PATH.slice(1, 7).map((x) => x[1])) s = step(s, e).state;
    expect(s.phase).toBe('offering');
    const r = step(s, { type: 'done' });
    expect(r.state.phase).toBe('done');
    expect(r.effects).toEqual([{ type: 'bye', reason: 'done' }]);
  });

  it('progress updates numbers only while sending', () => {
    const s = step(at('sending'), { type: 'progress', sentBytes: 5, ackedBytes: 3, totalBytes: 10 }).state;
    expect(s.progress).toEqual({ sentBytes: 5, ackedBytes: 3, totalBytes: 10 });
    expect(s.phase).toBe('sending');
  });

  it('path updates in connecting, offering and sending only', () => {
    for (const p of ['connecting', 'offering', 'sending'] as const) {
      expect(step(at(p), { type: 'path', path: 'relayed' }).state.path).toBe('relayed');
    }
    const sh = at('sharing');
    expect(step(sh, { type: 'path', path: 'relayed' }).state).toBe(sh);
  });
});

describe('pick phase', () => {
  it('share needs an item or text', () => {
    const s = initialSenderState();
    expect(step(s, { type: 'share' }).state).toBe(s);
  });
  it('pick replaces the selection; text defaults to null', () => {
    const s1 = step(initialSenderState(), { type: 'pick', items: [item], text: 'x' }).state;
    const s2 = step(s1, { type: 'pick', items: [item, item] }).state;
    expect(s2.items).toHaveLength(2);
    expect(s2.text).toBeNull();
  });
  it('clear empties the selection', () => {
    const s = step(step(initialSenderState(), { type: 'pick', items: [item], text: 't' }).state, {
      type: 'clear',
    }).state;
    expect(s.items).toEqual([]);
    expect(s.text).toBeNull();
  });
});

describe('deny', () => {
  it('-> cancelled [sendDeny, bye(cancel)]', () => {
    const r = step(at('allowPrompt'), { type: 'deny' });
    expect(r.state.phase).toBe('cancelled');
    expect(r.effects).toEqual([{ type: 'sendDeny' }, { type: 'bye', reason: 'cancel' }]);
  });
});

describe('failures and cancel', () => {
  const ACTIVE: SenderPhase[] = [
    'creating',
    'sharing',
    'handshaking',
    'allowPrompt',
    'connecting',
    'offering',
    'sending',
  ];
  const DATA: SenderPhase[] = ['connecting', 'offering', 'sending'];

  function expected(from: SenderPhase, terminal: 'failed' | 'cancelled') {
    const fx: object[] = [];
    if (DATA.includes(from)) fx.push({ type: 'cancelTransfer' });
    if (from === 'sending') fx.push({ type: 'releaseWakeLock' });
    if (from !== 'creating') fx.push({ type: 'bye', reason: terminal === 'failed' ? 'error' : 'cancel' });
    return fx;
  }

  for (const from of ACTIVE) {
    it(`error in ${from} -> failed with the code`, () => {
      const r = step(at(from), { type: 'error', code: 'connect_failed' });
      expect(r.state.phase).toBe('failed');
      expect(r.state.error).toBe('connect_failed');
      expect(r.effects).toEqual(expected(from, 'failed'));
    });
    it(`peerLeft in ${from} -> failed(peer_left)`, () => {
      const r = step(at(from), { type: 'peerLeft' });
      expect(r.state.phase).toBe('failed');
      expect(r.state.error).toBe('peer_left');
    });
    it(`peerCancelled in ${from} -> failed(cancelled_by_peer)`, () => {
      const r = step(at(from), { type: 'peerCancelled' });
      expect(r.state.error).toBe('cancelled_by_peer');
    });
    it(`cancel in ${from} -> cancelled`, () => {
      const r = step(at(from), { type: 'cancel' });
      expect(r.state.phase).toBe('cancelled');
      expect(r.state.error).toBeNull();
      expect(r.effects).toEqual(expected(from, 'cancelled'));
    });
  }

  it('errors in pick are ignored', () => {
    const s = initialSenderState();
    expect(step(s, { type: 'error', code: 'unexpected' }).state).toBe(s);
  });
});

describe('reset', () => {
  for (const terminal of ['done', 'partial', 'failed', 'cancelled'] as const) {
    it(`reset from ${terminal} -> fresh pick`, () => {
      let s = at('sending');
      if (terminal === 'partial') s = step(s, { type: 'fileFailed', fileIdx: 0, reason: 'unreadable' }).state;
      s =
        terminal === 'failed'
          ? step(s, { type: 'error', code: 'unexpected' }).state
          : terminal === 'cancelled'
            ? step(s, { type: 'cancel' }).state
            : step(s, { type: 'done' }).state;
      expect(s.phase).toBe(terminal);
      const r = step(s, { type: 'reset' });
      expect(r.state).toEqual(initialSenderState());
      expect(r.effects).toEqual([]);
    });
  }
});

describe('illegal events are ignored (same object, no effects)', () => {
  const ALL: SenderEvent[] = [
    { type: 'pick', items: [item] },
    { type: 'clear' },
    { type: 'share' },
    { type: 'slotCreated', ...slot },
    { type: 'peerJoined' },
    { type: 'peerInfo', label: 'x', sas: [] },
    { type: 'allow' },
    { type: 'deny' },
    { type: 'connected', path: 'direct' },
    { type: 'path', path: 'direct' },
    { type: 'accepted' },
    { type: 'progress', sentBytes: 1, ackedBytes: 1, totalBytes: 1 },
    { type: 'fileFailed', fileIdx: 0, reason: 'changed' },
    { type: 'done' },
    { type: 'peerLeft' },
    { type: 'peerCancelled' },
    { type: 'error', code: 'unexpected' },
    { type: 'cancel' },
    { type: 'reset' },
  ];
  const LEGAL: Record<string, SenderEvent['type'][]> = {
    pick: ['pick', 'clear', 'share'],
    creating: ['slotCreated', 'error', 'peerLeft', 'peerCancelled', 'cancel'],
    sharing: ['peerJoined', 'error', 'peerLeft', 'peerCancelled', 'cancel'],
    handshaking: ['peerInfo', 'error', 'peerLeft', 'peerCancelled', 'cancel'],
    allowPrompt: ['allow', 'deny', 'error', 'peerLeft', 'peerCancelled', 'cancel'],
    connecting: ['connected', 'path', 'error', 'peerLeft', 'peerCancelled', 'cancel'],
    offering: ['accepted', 'done', 'path', 'error', 'peerLeft', 'peerCancelled', 'cancel'],
    sending: ['progress', 'fileFailed', 'done', 'path', 'error', 'peerLeft', 'peerCancelled', 'cancel'],
  };
  for (const [phase, legal] of Object.entries(LEGAL)) {
    for (const e of ALL.filter((x) => !legal.includes(x.type))) {
      it(`${phase} ignores ${e.type}`, () => {
        const s = phase === 'pick' ? initialSenderState() : at(phase as SenderPhase);
        const r = step(s, e);
        expect(r.state).toBe(s);
        expect(r.effects).toEqual([]);
      });
    }
  }
});

describe('senderStage (screens.md 1)', () => {
  const want: Record<SenderPhase, string | null> = {
    pick: null,
    creating: null,
    sharing: 'waiting',
    handshaking: 'waiting',
    allowPrompt: 'waiting',
    connecting: 'connecting',
    offering: 'connecting',
    sending: 'sending',
    done: 'done',
    partial: 'done',
    failed: null,
    cancelled: null,
  };
  for (const p of SENDER_PHASES) it(p, () => expect(senderStage(p)).toBe(want[p]));
});
