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
  throw new Error('not implemented: FLOW-SENDER');
}

export function senderReducer(s: SenderState, e: SenderEvent): SenderStep {
  throw new Error('not implemented: FLOW-SENDER');
}

/** User-visible stage (screens.md 1). null means no stage label (pick..creating) or an error/cancel screen. */
export type SenderStage = 'waiting' | 'connecting' | 'sending' | 'done';
export function senderStage(phase: SenderPhase): SenderStage | null {
  throw new Error('not implemented: FLOW-SENDER');
}
