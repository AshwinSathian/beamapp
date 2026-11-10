// SignallingClient (frontend.md 4) over the /ws envelope (protocol.md 2). It never parses `d`.
//
// Lifecycle:
//   connect(): opens `<origin with http->ws>/ws`, sends {t:'join',slot,role,tok,proto,build} on open, resolves
//     {peerPresent} on {t:'joined'} and stores the single-use resume token. Before `joined`, a close rejects with
//     AppError(closeToErrorCode(code, lastErrCode)).
//   After joined, an unexpected close schedules a rejoin: attempts at REJOIN_BACKOFF_MS[i] after each failure
//     (250, 500, 1000, 2000, 4000 ms; total < signalling.resumeTokenTtlMs). Each attempt opens a new socket and
//     sends {t:'rejoin',resume,proto,build}. A {t:'err',code:'bad_token'} on a rejoin makes the NEXT attempt a
//     full `join` with the slot token (protocol.md 2: resume tokens). A successful `joined` stores the new resume
//     token, resets the attempt count, calls onPeer(joined.peer) and flushes the queue.
//   Fatal closes (no retry): 4001, 4004, 4009 -> onClosed(code, reason) at once. Attempts exhausted ->
//     onClosed(last code, last reason).
//   Lost session: if the client had been joined before and a later full `join` (after bad_token) is refused with
//     4004 or err slot_not_found, the server lost the slot (it restarted; slots and resume tokens are memory-only,
//     ADR-0006): onClosed(4004, 'session_lost') at once. closeToErrorCode(4004, 'session_lost') -> host_offline,
//     whose copy ("It may be restarting… Try again") is right for both sides. A 4004 on the FIRST join stays
//     slot_not_found.
//   Stale sockets: the server replaces an existing socket of the same (slot, role) when a valid rejoin arrives
//     (server.md 6), so the client never gets 4009 for its own rejoin; 4009 on a join stays fatal.
//   send(d) and markActive() while not joined are queued in call order and flushed in that order on joined.
//   bye(reason) sends {t:'bye',reason}, closes with 1000, and never rejoins or calls onClosed.
//
// SeqGuard enforces protocol.md 3.2 / engine.md: sealed signalling seq must be strictly greater than the last
// accepted seq for that direction. check(seq) runs BEFORE openSig (throws replay); commit(seq) runs only AFTER
// openSig succeeded, so a forged frame with a huge seq cannot advance the guard and lock the session out.
// One guard per incoming direction. A re-handshake (new keys, seq from 0 again) uses NEW guards.
// openSealedSig(o, d) is the only way the app opens sealed signalling: decodeSig -> kind must be 1
// (ProtocolError('bad_kind') otherwise) -> guard.check -> openSig -> guard.commit -> message.
import type { Clock } from '../engine/io';
import type { DirTag } from '../engine/aead';
import type { SealedSigMessage } from '../engine/messages';
import type { ErrorCode } from '../flows/errors';

export const REJOIN_BACKOFF_MS = [250, 500, 1000, 2000, 4000] as const;

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: (() => void) | null;
}
export type WebSocketCtor = new (url: string) => WebSocketLike;

export interface SignallingOptions {
  origin: string;
  slotId: string;
  role: 's' | 'r';
  token: string;
  proto: number;
  build: string;
  /** Defaults to globalThis.WebSocket. */
  WebSocket?: WebSocketCtor;
  /** Defaults to a real clock (Date.now / setTimeout). */
  clock?: Clock;
}

/**
 * Close code first, then the last {t:'err'} code seen on that socket:
 *   4001 or proto_unsupported -> proto_mismatch; 4004 or slot_not_found -> slot_not_found; slot_expired -> slot_expired;
 *   4009 or role_taken -> already_claimed; 4008 or rate_limited -> rate_limited; bad_token -> unexpected;
 *   4004 with errCode 'session_lost' -> host_offline (checked before the plain 4004 rule);
 *   anything else (1006, 1011, 1012, network) -> host_offline.
 */
export function closeToErrorCode(code: number, errCode?: string): ErrorCode {
  throw new Error('not implemented: NET-SIGNAL');
}

/** ws(s) URL of /ws for an http(s) origin: 'https://a' -> 'wss://a/ws', 'http://127.0.0.1:8792' -> 'ws://127.0.0.1:8792/ws'. */
export function wsUrl(origin: string): string {
  throw new Error('not implemented: NET-SIGNAL');
}

export class SignallingClient {
  constructor(o: SignallingOptions) {
    throw new Error('not implemented: NET-SIGNAL');
  }
  connect(): Promise<{ peerPresent: boolean }> {
    throw new Error('not implemented: NET-SIGNAL');
  }
  send(d: string): void {
    throw new Error('not implemented: NET-SIGNAL');
  }
  onMessage(cb: (d: string) => void): void {
    throw new Error('not implemented: NET-SIGNAL');
  }
  onPeer(cb: (present: boolean) => void): void {
    throw new Error('not implemented: NET-SIGNAL');
  }
  /** Called once, after rejoin attempts are exhausted or on a fatal close. */
  onClosed(cb: (code: number, reason: string) => void): void {
    throw new Error('not implemented: NET-SIGNAL');
  }
  markActive(): void {
    throw new Error('not implemented: NET-SIGNAL');
  }
  bye(reason: 'done' | 'cancel' | 'error'): void {
    throw new Error('not implemented: NET-SIGNAL');
  }
}

export class SeqGuard {
  /** Throws ProtocolError('replay') unless seq is strictly greater than every committed seq. Does not record. */
  check(seq: bigint): void {
    throw new Error('not implemented: NET-SIGNAL');
  }
  /** Records seq as accepted. Call only after openSig succeeded for it. */
  commit(seq: bigint): void {
    throw new Error('not implemented: NET-SIGNAL');
  }
}

export function openSealedSig(
  o: { key: Uint8Array; slotId: Uint8Array; dirTag: DirTag; guard: SeqGuard },
  d: string,
): Promise<SealedSigMessage> {
  throw new Error('not implemented: NET-SIGNAL');
}
