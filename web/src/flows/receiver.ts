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
//   receiving    progress, fileDone, filesDone, fileFailed, verified, done -> done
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
import { maxDigestFiles } from '../engine/pipe';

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
  /** Several fileDone at once, in order (receiver.deps batches them: audit N7). */
  | { type: 'filesDone'; fileIdxs: number[] }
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

/** Q30: Verify is offered only when one `done` frame can carry a digest per file. The UI hides the option otherwise. */
export function canVerify(m: ManifestSummary | null): boolean {
  return m !== null && m.fileCount > 0 && m.fileCount <= maxDigestFiles;
}

export function initialReceiverState(o: {
  slotId: string;
  linkValid: boolean;
  inAppBrowser: boolean;
  /** Defaults to true. */
  webrtcAvailable?: boolean;
}): ReceiverState {
  const base: ReceiverState = {
    phase: 'landing',
    slotId: o.slotId,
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
  };
  const error: ErrorCode | null = !o.linkValid
    ? 'link_invalid'
    : o.inAppBrowser
      ? 'in_app_browser'
      : o.webrtcAvailable === false
        ? 'webrtc_unavailable'
        : null;
  return error ? { ...base, phase: 'failed', error } : base;
}

export function initialReceiverEffects(s: ReceiverState): ReceiverEffect[] {
  return s.phase === 'failed' && (s.error === 'in_app_browser' || s.error === 'webrtc_unavailable')
    ? [{ type: 'restoreLink' }]
    : [];
}

const ACTIVE: readonly ReceiverPhase[] = [
  'claiming',
  'handshaking',
  'waitingAllow',
  'connecting',
  'reviewing',
  'choosingDestination',
  'receiving',
];
const DATA: readonly ReceiverPhase[] = ['connecting', 'reviewing', 'choosingDestination', 'receiving'];

/** Enters a terminal phase with the ordered cleanup effects from the header. */
function finish(
  s: ReceiverState,
  phase: 'done' | 'failed' | 'cancelled',
  error: ErrorCode | null,
): ReceiverStep {
  const effects: ReceiverEffect[] = [];
  // Q36: cancelTransfer is fire and forget; the sink abort may still be running when the next screen shows.
  if (phase !== 'done' && DATA.includes(s.phase)) effects.push({ type: 'cancelTransfer' });
  if (s.phase === 'receiving') effects.push({ type: 'releaseWakeLock' });
  if (s.phase !== 'claiming') {
    effects.push({
      type: 'bye',
      reason: phase === 'failed' ? 'error' : phase === 'cancelled' ? 'cancel' : 'done',
    });
  }
  // Terminal phases drop the receiver token; the bye effect is already built.
  return { state: { ...s, phase, error, receiverToken: null }, effects };
}

/** doneFiles plus a batch, or null when the batch adds nothing. One copy per batch, not per file (audit N7). */
function withDone(s: ReceiverState, idxs: readonly number[]): ReceiverState | null {
  // The engine finishes files in fileIdx order, so a batch usually lies wholly past the last done file and is
  // appended as is; anything else is deduplicated.
  const last = s.doneFiles.length ? (s.doneFiles[s.doneFiles.length - 1] as number) : -1;
  const ordered = idxs.every((i, k) => i > (k ? (idxs[k - 1] as number) : last));
  let add: readonly number[] = idxs;
  if (!ordered) {
    const seen = new Set(s.doneFiles);
    const fresh: number[] = [];
    for (const i of idxs) {
      if (seen.has(i)) continue;
      seen.add(i);
      fresh.push(i);
    }
    add = fresh;
  }
  return add.length ? { ...s, doneFiles: [...s.doneFiles, ...add] } : null;
}

export function receiverReducer(s: ReceiverState, e: ReceiverEvent): ReceiverStep {
  const ignore: ReceiverStep = { state: s, effects: [] };
  const go = (patch: Partial<ReceiverState>, ...effects: ReceiverEffect[]): ReceiverStep => ({
    state: { ...s, ...patch },
    effects,
  });

  if (s.phase === 'done') {
    return e.type === 'verified' && s.verify
      ? go({ verified: { ...s.verified, [e.fileIdx]: e.ok } })
      : ignore;
  }
  if (s.phase === 'landing')
    return e.type === 'receive' ? go({ phase: 'claiming' }, { type: 'claim' }) : ignore;
  // A batch can trail a cancel or an error that was dispatched directly: its files were finished on disk before
  // that, so they still count (the partial screens say how many arrived).
  if ((s.phase === 'cancelled' || s.phase === 'failed') && e.type === 'filesDone') {
    const next = withDone(s, e.fileIdxs);
    return next ? { state: next, effects: [] } : ignore;
  }
  if (!ACTIVE.includes(s.phase)) return ignore;
  switch (e.type) {
    case 'error':
      return finish(s, 'failed', e.code);
    case 'peerLeft':
      return finish(s, 'failed', 'peer_left');
    case 'peerCancelled':
      return finish(s, 'failed', 'cancelled_by_peer');
    case 'cancel':
      return finish(s, 'cancelled', null);
    case 'text':
      return DATA.includes(s.phase) ? go({ text: e.body }) : ignore;
    case 'path':
      return DATA.includes(s.phase) ? go({ path: e.path }) : ignore;
  }

  switch (s.phase) {
    case 'claiming':
      return e.type === 'claimed'
        ? go({ phase: 'handshaking', receiverToken: e.receiverToken }, { type: 'connectSignalling' })
        : ignore;
    case 'handshaking':
      return e.type === 'peerInfo'
        ? go({ phase: 'waitingAllow', peer: { label: e.label, sas: e.sas } })
        : ignore;
    case 'waitingAllow':
      if (e.type === 'allowed') return go({ phase: 'connecting' });
      if (e.type === 'denied') return finish(s, 'failed', 'sender_declined');
      return ignore;
    case 'connecting':
      if (e.type === 'connected') return go({ path: e.path });
      if (e.type === 'manifest') {
        const { sink } = e.summary;
        if (sink.kind === 'refuse') return finish(s, 'failed', sink.reason ?? 'too_large_for_browser');
        const textOnly = e.summary.fileCount === 0 && e.summary.dirCount === 0;
        return go({ manifest: e.summary, ...(textOnly ? {} : { phase: 'reviewing' as const }) });
      }
      if (e.type === 'done') {
        const m = s.manifest;
        return m && m.fileCount === 0 && m.dirCount === 0 ? finish(s, 'done', null) : ignore;
      }
      return ignore;
    case 'reviewing':
      if (e.type === 'save' && s.manifest) {
        return go(
          { phase: 'choosingDestination', verify: e.verify && canVerify(s.manifest), notice: null },
          { type: 'pickDestination', sink: s.manifest.sink.kind },
        );
      }
      if (e.type === 'decline') {
        return go(
          { phase: 'declined', receiverToken: null },
          { type: 'declineTransfer' },
          { type: 'bye', reason: 'cancel' },
        );
      }
      return ignore;
    case 'choosingDestination':
      if (e.type === 'destinationReady') {
        return go({ phase: 'receiving' }, { type: 'accept', verify: s.verify }, { type: 'acquireWakeLock' });
      }
      if (e.type === 'pickerCancelled') return go({ phase: 'reviewing' });
      if (e.type === 'folderBlocked') return go({ phase: 'reviewing', notice: 'folder_blocked' });
      return ignore;
    case 'receiving':
      switch (e.type) {
        case 'progress':
          return go({ progress: { writtenBytes: e.writtenBytes, totalBytes: e.totalBytes } });
        case 'fileDone':
          return s.doneFiles.includes(e.fileIdx) ? ignore : go({ doneFiles: [...s.doneFiles, e.fileIdx] });
        case 'filesDone': {
          const next = withDone(s, e.fileIdxs);
          return next ? { state: next, effects: [] } : ignore;
        }
        case 'fileFailed':
          return go({ failedFiles: [...s.failedFiles, { fileIdx: e.fileIdx, reason: e.reason }] });
        case 'verified':
          // Q30: a result only counts when the user asked for Verify; the engine emits it per matching digest.
          return s.verify ? go({ verified: { ...s.verified, [e.fileIdx]: e.ok } }) : ignore;
        case 'done':
          return finish(s, 'done', null);
      }
      return ignore;
  }
  return ignore;
}

/** User-visible stage (screens.md 1). null: no stage label (landing, claiming) or an error/notice screen. */
export type ReceiverStage = 'waiting' | 'connecting' | 'receiving' | 'done';
export function receiverStage(phase: ReceiverPhase): ReceiverStage | null {
  switch (phase) {
    case 'handshaking':
    case 'waitingAllow':
    case 'reviewing':
    case 'choosingDestination':
      return 'waiting';
    case 'connecting':
      return 'connecting';
    case 'receiving':
      return 'receiving';
    case 'done':
      return 'done';
    default:
      return null;
  }
}
