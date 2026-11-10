// Receiver flow: a pure reducer (frontend.md 3, docs/design/screens.md 1). Same contract as sender.ts: illegal
// events return the SAME state object and no effects; effects are run by receiver.svelte.ts in order.
//
// Phases and legal events (anything not listed is ignored):
//   landing      receive -> claiming [claim]
//   claiming     claimed -> handshaking [connectSignalling]
//   handshaking  peerInfo -> waitingAllow (stores the sender's label and the 5-emoji code)
//   waitingAllow allowed -> connecting; denied -> failed(sender_declined)
//   connecting   connected -> connecting (stores path); manifest -> reviewing, or failed(in_app_browser |
//                too_large_for_browser) when manifest.sink.kind is 'refuse'; text-only manifest (fileCount 0
//                and dirCount 0) is stored and stays connecting until text/done
//   reviewing    save -> choosingDestination [pickDestination(sink kind)] (verify stored);
//                decline -> declined [declineTransfer, bye(cancel)]; notice dismissal is a UI concern
//   choosingDestination destinationReady -> receiving [accept(verify), acquireWakeLock];
//                pickerCancelled -> reviewing (not an error); folderBlocked -> reviewing with notice 'folder_blocked'
//   receiving    progress, fileDone, fileFailed, verified, done -> done
//   connecting..receiving: text (stores body), path (updates path)
//   connecting: done -> done only when a manifest with fileCount 0 and dirCount 0 was stored (text-only send)
//   claiming..receiving: error -> failed; peerLeft -> failed(peer_left); peerCancelled -> failed(cancelled_by_peer);
//                cancel -> cancelled
//   done: verified (read-back results may arrive after done)
//
// The initial state is `landing`, or `failed` with (first match wins) link_invalid when the URL fragment did not
// decode to 16 bytes (router.ts), in_app_browser when the environment is an in-app browser, webrtc_unavailable when
// RTCPeerConnection is missing or cannot be constructed. No network call happens before these checks.
// initialReceiverEffects(state): [restoreLink] when the initial state is failed(in_app_browser) or
// failed(webrtc_unavailable) (the fragment was stripped on load; restoring it lets "Open in browser" and Copy link
// carry the key, router.ts restoreLink); [] otherwise, including failed(link_invalid). The wrapper runs these once
// at mount, before rendering.
//
// Effects when entering a terminal phase, in this order:
//   1. cancelTransfer   when entering failed or cancelled from connecting, reviewing, choosingDestination or receiving
//   2. releaseWakeLock  whenever the phase being left is receiving
//   3. bye(reason)      whenever signalling was started (phase was handshaking or later): done -> 'done',
//                       cancelled -> 'cancel', failed -> 'error'
// decline is the exception: [declineTransfer, bye('cancel')].
// pickDestination MUST be run synchronously by the wrapper inside the Save click (sinks.md 2: user activation).
import type { ErrorCode } from './errors';
import type { FileFailReason } from '../engine/messages';
import type { SinkKind } from '../sinks/select';

export const RECEIVER_PHASES = [
  'landing',
  'claiming',
  'handshaking',
  'waitingAllow',
  'connecting',
  'reviewing',
  'choosingDestination',
  'receiving',
  'done',
  'failed',
  'declined',
  'cancelled',
] as const;
export type ReceiverPhase = (typeof RECEIVER_PHASES)[number];

export interface ManifestSummary {
  fileCount: number;
  dirCount: number;
  totalBytes: number;
  maxFileBytes: number;
  sink: { kind: SinkKind; reason?: 'in_app_browser' | 'too_large_for_browser' };
}

export interface ReceiverState {
  phase: ReceiverPhase;
  slotId: string;
  receiverToken: string | null;
  /** The sender's peerInfo label and the 5-emoji code. */
  peer: { label: string; sas: string[] } | null;
  path: 'direct' | 'relayed' | null;
  manifest: ManifestSummary | null;
  text: string | null;
  verify: boolean;
  progress: { writtenBytes: number; totalBytes: number };
  doneFiles: number[];
  failedFiles: { fileIdx: number; reason: FileFailReason }[];
  /** Read-back results by fileIdx (sinks.md 6). */
  verified: Record<number, boolean>;
  notice: 'folder_blocked' | null;
  error: ErrorCode | null;
}

export type ReceiverEvent =
  | { type: 'receive' }
  | { type: 'claimed'; receiverToken: string }
  | { type: 'peerInfo'; label: string; sas: string[] }
  | { type: 'allowed' }
  | { type: 'denied' }
  | { type: 'connected'; path: 'direct' | 'relayed' }
  | { type: 'path'; path: 'direct' | 'relayed' }
  | { type: 'manifest'; summary: ManifestSummary }
  | { type: 'text'; body: string }
  | { type: 'save'; verify: boolean }
  | { type: 'destinationReady' }
  | { type: 'pickerCancelled' }
  | { type: 'folderBlocked' }
  | { type: 'decline' }
  | { type: 'progress'; writtenBytes: number; totalBytes: number }
  | { type: 'fileDone'; fileIdx: number }
  | { type: 'fileFailed'; fileIdx: number; reason: FileFailReason }
  | { type: 'verified'; fileIdx: number; ok: boolean }
  | { type: 'done' }
  | { type: 'peerLeft' }
  | { type: 'peerCancelled' }
  | { type: 'error'; code: ErrorCode }
  | { type: 'cancel' };

export type ReceiverEffect =
  | { type: 'restoreLink' }
  | { type: 'claim' }
  | { type: 'connectSignalling' }
  | { type: 'pickDestination'; sink: SinkKind }
  | { type: 'accept'; verify: boolean }
  | { type: 'declineTransfer' }
  | { type: 'cancelTransfer' }
  | { type: 'acquireWakeLock' }
  | { type: 'releaseWakeLock' }
  | { type: 'bye'; reason: 'done' | 'cancel' | 'error' };

export interface ReceiverStep {
  state: ReceiverState;
  effects: ReceiverEffect[];
}

export function initialReceiverState(o: {
  slotId: string;
  linkValid: boolean;
  inAppBrowser: boolean;
  /** Defaults to true. */
  webrtcAvailable?: boolean;
}): ReceiverState {
  throw new Error('not implemented: FLOW-RECEIVER');
}

export function initialReceiverEffects(s: ReceiverState): ReceiverEffect[] {
  throw new Error('not implemented: FLOW-RECEIVER');
}

export function receiverReducer(s: ReceiverState, e: ReceiverEvent): ReceiverStep {
  throw new Error('not implemented: FLOW-RECEIVER');
}

/** User-visible stage (screens.md 1). null: no stage label (landing, claiming) or an error/notice screen. */
export type ReceiverStage = 'waiting' | 'connecting' | 'receiving' | 'done';
export function receiverStage(phase: ReceiverPhase): ReceiverStage | null {
  throw new Error('not implemented: FLOW-RECEIVER');
}
