// Sender flow: a pure reducer (frontend.md 3, docs/design/screens.md 1). No IO, no clocks, no randomness.
// `senderReducer(state, event)` returns the next state and the effects the runes wrapper (sender.svelte.ts) must
// run, in order. An event that is not legal in the current phase returns the SAME state object and no effects.
//
// Phases and legal events (anything not listed is ignored):
//   pick         pick, clear, share (needs >= 1 item or text)            share -> creating  [createSlot]
//   creating     slotCreated -> sharing [connectSignalling]; error
//   sharing      peerJoined -> handshaking
//   handshaking  peerInfo -> allowPrompt
//   allowPrompt  allow -> connecting [sendAllow, startPeer]; deny -> cancelled [sendDeny, bye(cancel)]
//   connecting   connected -> offering [startTransfer]
//   offering     accepted -> sending [acquireWakeLock]; done (text-only) -> done
//   sending      progress, fileFailed, done -> done | partial (partial when any file failed)
//   creating..sending: error -> failed; peerLeft -> failed(peer_left); peerCancelled -> failed(cancelled_by_peer);
//                      cancel -> cancelled
//   connecting..sending: path (updates state.path only)
//   done | partial | failed | cancelled: reset -> initialSenderState() [no effects]
//
// Effects when entering a terminal phase, in this order:
//   1. cancelTransfer   when entering failed or cancelled from connecting, offering or sending
//   2. releaseWakeLock  whenever the phase being left is sending
//   3. bye(reason)      whenever state.slot is set: done/partial -> 'done', cancelled -> 'cancel', failed -> 'error'
// deny is the exception: [sendDeny, bye('cancel')].
import type { ErrorCode } from './errors';
import type { FileFailReason } from '../engine/messages';

export const SENDER_PHASES = [
  'pick',
  'creating',
  'sharing',
  'handshaking',
  'allowPrompt',
  'connecting',
  'offering',
  'sending',
  'done',
  'partial',
  'failed',
  'cancelled',
] as const;
export type SenderPhase = (typeof SENDER_PHASES)[number];

export interface PickedItem {
  /** Relative path with '/' separators as picked (sanitised later by the receiver). */
  path: string;
  kind: 'file' | 'dir';
  /** 0 for directories. */
  size: number;
}

export interface SenderState {
  phase: SenderPhase;
  items: PickedItem[];
  text: string | null;
  slot: { slotId: string; senderToken: string; link: string; expiresAt: number } | null;
  /** The receiver's peerInfo label and the 5-emoji code, once both confirms verified. */
  peer: { label: string; sas: string[] } | null;
  path: 'direct' | 'relayed' | null;
  progress: { sentBytes: number; ackedBytes: number; totalBytes: number };
  failedFiles: { fileIdx: number; reason: FileFailReason }[];
  error: ErrorCode | null;
}

export type SenderEvent =
  | { type: 'pick'; items: PickedItem[]; text?: string }
  | { type: 'clear' }
  | { type: 'share' }
  | { type: 'slotCreated'; slotId: string; senderToken: string; link: string; expiresAt: number }
  | { type: 'peerJoined' }
  | { type: 'peerInfo'; label: string; sas: string[] }
  | { type: 'allow' }
  | { type: 'deny' }
  | { type: 'connected'; path: 'direct' | 'relayed' }
  | { type: 'path'; path: 'direct' | 'relayed' }
  | { type: 'accepted' }
  | { type: 'progress'; sentBytes: number; ackedBytes: number; totalBytes: number }
  | { type: 'fileFailed'; fileIdx: number; reason: FileFailReason }
  | { type: 'done' }
  | { type: 'peerLeft' }
  | { type: 'peerCancelled' }
  | { type: 'error'; code: ErrorCode }
  | { type: 'cancel' }
  | { type: 'reset' };

export type SenderEffect =
  | { type: 'createSlot' }
  | { type: 'connectSignalling' }
  | { type: 'sendAllow' }
  | { type: 'sendDeny' }
  | { type: 'startPeer' }
  | { type: 'startTransfer' }
  | { type: 'cancelTransfer' }
  | { type: 'acquireWakeLock' }
  | { type: 'releaseWakeLock' }
  | { type: 'bye'; reason: 'done' | 'cancel' | 'error' };

export interface SenderStep {
  state: SenderState;
  effects: SenderEffect[];
}

export function initialSenderState(): SenderState {
  return {
    phase: 'pick',
    items: [],
    text: null,
    slot: null,
    peer: null,
    path: null,
    progress: { sentBytes: 0, ackedBytes: 0, totalBytes: 0 },
    failedFiles: [],
    error: null,
  };
}

const ACTIVE: readonly SenderPhase[] = [
  'creating',
  'sharing',
  'handshaking',
  'allowPrompt',
  'connecting',
  'offering',
  'sending',
];
const DATA: readonly SenderPhase[] = ['connecting', 'offering', 'sending'];

/** Enters a terminal phase with the ordered cleanup effects from the header. */
function finish(
  s: SenderState,
  phase: 'done' | 'partial' | 'failed' | 'cancelled',
  error: ErrorCode | null,
): SenderStep {
  const effects: SenderEffect[] = [];
  if ((phase === 'failed' || phase === 'cancelled') && DATA.includes(s.phase)) {
    effects.push({ type: 'cancelTransfer' });
  }
  if (s.phase === 'sending') effects.push({ type: 'releaseWakeLock' });
  if (s.slot) {
    const reason = phase === 'failed' ? 'error' : phase === 'cancelled' ? 'cancel' : 'done';
    effects.push({ type: 'bye', reason });
  }
  // Terminal phases drop the slot (token + link with K_link); the bye effect is already built from it.
  return { state: { ...s, phase, error, slot: null }, effects };
}

export function senderReducer(s: SenderState, e: SenderEvent): SenderStep {
  const ignore: SenderStep = { state: s, effects: [] };
  const go = (patch: Partial<SenderState>, ...effects: SenderEffect[]): SenderStep => ({
    state: { ...s, ...patch },
    effects,
  });

  if (s.phase === 'done' || s.phase === 'partial' || s.phase === 'failed' || s.phase === 'cancelled') {
    return e.type === 'reset' ? { state: initialSenderState(), effects: [] } : ignore;
  }
  if (ACTIVE.includes(s.phase)) {
    switch (e.type) {
      case 'error':
        return finish(s, 'failed', e.code);
      case 'peerLeft':
        return finish(s, 'failed', 'peer_left');
      case 'peerCancelled':
        return finish(s, 'failed', 'cancelled_by_peer');
      case 'cancel':
        return finish(s, 'cancelled', null);
      case 'path':
        if (DATA.includes(s.phase)) return go({ path: e.path });
        return ignore;
    }
  }

  switch (s.phase) {
    case 'pick':
      if (e.type === 'pick') return go({ items: e.items, text: e.text ?? null });
      if (e.type === 'clear') return go({ items: [], text: null });
      if (e.type === 'share' && (s.items.length > 0 || s.text)) {
        return go({ phase: 'creating' }, { type: 'createSlot' });
      }
      return ignore;
    case 'creating':
      if (e.type === 'slotCreated') {
        const { slotId, senderToken, link, expiresAt } = e;
        return go(
          { phase: 'sharing', slot: { slotId, senderToken, link, expiresAt } },
          { type: 'connectSignalling' },
        );
      }
      return ignore;
    case 'sharing':
      return e.type === 'peerJoined' ? go({ phase: 'handshaking' }) : ignore;
    case 'handshaking':
      return e.type === 'peerInfo'
        ? go({ phase: 'allowPrompt', peer: { label: e.label, sas: e.sas } })
        : ignore;
    case 'allowPrompt':
      if (e.type === 'allow')
        return go({ phase: 'connecting' }, { type: 'sendAllow' }, { type: 'startPeer' });
      if (e.type === 'deny') {
        return go(
          { phase: 'cancelled', slot: null },
          { type: 'sendDeny' },
          { type: 'bye', reason: 'cancel' },
        );
      }
      return ignore;
    case 'connecting':
      return e.type === 'connected'
        ? go({ phase: 'offering', path: e.path }, { type: 'startTransfer' })
        : ignore;
    case 'offering':
      if (e.type === 'accepted') return go({ phase: 'sending' }, { type: 'acquireWakeLock' });
      if (e.type === 'done' && s.items.length === 0) return finish(s, 'done', null); // text-only: nothing was sent as files
      return ignore;
    case 'sending':
      if (e.type === 'progress') {
        const { sentBytes, ackedBytes, totalBytes } = e;
        return go({ progress: { sentBytes, ackedBytes, totalBytes } });
      }
      if (e.type === 'fileFailed') {
        return go({ failedFiles: [...s.failedFiles, { fileIdx: e.fileIdx, reason: e.reason }] });
      }
      if (e.type === 'done') return finish(s, s.failedFiles.length ? 'partial' : 'done', null);
      return ignore;
  }
  return ignore;
}

/**
 * The receiver stopped before the offer was accepted, so nothing was sent: the sender shows the decline variant of
 * cancelled_by_peer (copy.md 7), not "Finished files are saved".
 */
export function peerDeclined(error: ErrorCode | null, from: SenderPhase | null): boolean {
  return error === 'cancelled_by_peer' && from !== null && BEFORE_DATA.includes(from);
}
const BEFORE_DATA: readonly SenderPhase[] = ['handshaking', 'allowPrompt', 'connecting', 'offering'];

/** User-visible stage (screens.md 1). null means no stage label (pick..creating) or an error/cancel screen. */
export type SenderStage = 'waiting' | 'connecting' | 'sending' | 'done';
export function senderStage(phase: SenderPhase): SenderStage | null {
  switch (phase) {
    case 'sharing':
    case 'handshaking':
    case 'allowPrompt':
      return 'waiting';
    case 'connecting':
    case 'offering':
      return 'connecting';
    case 'sending':
      return 'sending';
    case 'done':
    case 'partial':
      return 'done';
    default:
      return null;
  }
}
