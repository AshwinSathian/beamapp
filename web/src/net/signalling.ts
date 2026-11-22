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
//   Role taken: a valid rejoin replaces the old socket (server.md 6), but a rejoin socket that died before
//     `joined` has used the token, and the full-join fallback can meet the server still holding the dead side
//     (until ping/pong times out). So after a joined session, 4009 on a fallback full join that follows a
//     rejoin that opened is retried every 4000 ms until min(resumeTokenTtlMs, ROLE_TAKEN_RETRY_TOTAL_MS) have
//     passed since the first 4009, then it is fatal. 4009 on the first-ever join is fatal at once.
//   Attempt timeout: every socket attempt that has not reached `joined` within SIGNAL_ATTEMPT_TIMEOUT_MS is
//     closed and treated like a failed close, so connect() always settles.
//   Server close 1000 'slot_closed' (slot ended) is final like 'replaced': onClosed(1000,'slot_closed'), no retry.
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
import { decodeSig, openSig } from '../engine/aead';
import { b64uDecode } from '../engine/bytes';
import { ProtocolError } from '../engine/errors';
import { P } from '../engine/params';
import { AppError, type ErrorCode } from '../flows/errors';

export const REJOIN_BACKOFF_MS = [250, 500, 1000, 2000, 4000] as const;
/** A socket that has not reached `joined` this long after being created is closed (Q63). */
export const SIGNAL_ATTEMPT_TIMEOUT_MS = 10_000;
/** Delay between role_taken retries (the last backoff step). */
const ROLE_TAKEN_RETRY_MS = 4000;
/** Upper bound on retrying 4009 role_taken after a rejoin fallback (the server's ping + pong timeout is 35 s) (Q63). */
export const ROLE_TAKEN_RETRY_TOTAL_MS = 40_000;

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
  if (code === 4004 && errCode === 'session_lost') return 'host_offline';
  if (code === 4001 || errCode === 'proto_unsupported') return 'proto_mismatch';
  if (code === 4004 || errCode === 'slot_not_found') return 'slot_not_found';
  if (errCode === 'slot_expired' || errCode === 'slot_closed') return 'slot_expired';
  if (code === 4009 || errCode === 'role_taken') return 'already_claimed';
  if (code === 4008 || errCode === 'rate_limited') return 'rate_limited';
  if (errCode === 'bad_token') return 'unexpected';
  return 'host_offline';
}

/** ws(s) URL of /ws for an http(s) origin: 'https://a' -> 'wss://a/ws', 'http://127.0.0.1:8792' -> 'ws://127.0.0.1:8792/ws'. */
export function wsUrl(origin: string): string {
  return origin.replace(/^http/, 'ws') + '/ws';
}

const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (cb, ms) => setTimeout(cb, ms),
  clearTimeout: (h) => {
    clearTimeout(h as ReturnType<typeof setTimeout>);
  },
};

const OPEN = 1;

export class SignallingClient {
  private readonly o: SignallingOptions;
  private readonly clock: Clock;
  private sock: WebSocketLike | null = null;
  private joined = false;
  private everJoined = false;
  private fullJoin = true; // next attempt: full join with the slot token (false = rejoin with resume)
  private resume = '';
  private attempt = 0;
  private timer: unknown = null;
  private attemptTimer: unknown = null;
  private rejoinOpened = false; // a rejoin socket opened since the last joined
  private roleTakenSince = -1;
  private ended = false; // bye() or onClosed already delivered: no more sockets
  private queue: object[] = [];
  private first: { resolve: (v: { peerPresent: boolean }) => void; reject: (e: unknown) => void } | null =
    null;
  private msgCb: (d: string) => void = () => undefined;
  private peerCb: (present: boolean) => void = () => undefined;
  private closedCb: (code: number, reason: string) => void = () => undefined;

  constructor(o: SignallingOptions) {
    this.o = o;
    this.clock = o.clock ?? realClock;
  }

  connect(): Promise<{ peerPresent: boolean }> {
    return new Promise((resolve, reject) => {
      this.first = { resolve, reject };
      this.open();
    });
  }
  send(d: string): void {
    this.emit({ t: 'msg', d });
  }
  onMessage(cb: (d: string) => void): void {
    this.msgCb = cb;
  }
  onPeer(cb: (present: boolean) => void): void {
    this.peerCb = cb;
  }
  /** Called once, after rejoin attempts are exhausted or on a fatal close. */
  onClosed(cb: (code: number, reason: string) => void): void {
    this.closedCb = cb;
  }
  markActive(): void {
    this.emit({ t: 'active' });
  }
  bye(reason: 'done' | 'cancel' | 'error'): void {
    if (this.ended) return;
    this.ended = true;
    this.clock.clearTimeout(this.timer);
    this.clock.clearTimeout(this.attemptTimer);
    // before the first joined nobody else is waiting: settle connect() rather than leave it pending
    this.first?.reject(new AppError('unexpected', 'bye before joined'));
    this.first = null;
    const s = this.sock;
    this.sock = null;
    this.queue = [];
    if (!s) return;
    if (this.joined && s.readyState === OPEN) s.send(JSON.stringify({ t: 'bye', reason }));
    s.close(1000, '');
  }

  private emit(m: object): void {
    if (this.joined && this.sock?.readyState === OPEN) this.sock.send(JSON.stringify(m));
    else this.queue.push(m);
  }

  private open(): void {
    const { slotId, role, token, proto, build } = this.o;
    const Ws = this.o.WebSocket ?? (globalThis.WebSocket as unknown as WebSocketCtor);
    const s = new Ws(wsUrl(this.o.origin));
    const full = this.fullJoin || !this.resume;
    let err: string | undefined;
    this.sock = s;
    this.attemptTimer = this.clock.setTimeout(() => {
      if (s !== this.sock) return;
      this.sock = null;
      try {
        s.close();
      } catch {
        /* already dead */
      }
      this.onSockClosed(1006, 'timeout', err, full);
    }, SIGNAL_ATTEMPT_TIMEOUT_MS);
    s.onopen = () => {
      if (s !== this.sock) return;
      // resume tokens are single use (protocol.md 2): never replay one
      const resume = this.resume;
      this.resume = '';
      if (!full) this.rejoinOpened = true;
      s.send(
        JSON.stringify(
          full
            ? { t: 'join', slot: slotId, role, tok: token, proto, build }
            : { t: 'rejoin', resume, proto, build },
        ),
      );
    };
    s.onmessage = (ev) => {
      if (s !== this.sock || typeof ev.data !== 'string') return;
      let m: null | {
        t?: unknown;
        d?: unknown;
        peer?: unknown;
        state?: unknown;
        resume?: unknown;
        code?: unknown;
      };
      try {
        m = JSON.parse(ev.data) as typeof m;
      } catch {
        return;
      }
      if (m === null || typeof m !== 'object') return;
      if (m.t === 'joined') this.onJoined(m.peer === true, typeof m.resume === 'string' ? m.resume : '');
      else if (m.t === 'msg' && typeof m.d === 'string') this.msgCb(m.d);
      else if (m.t === 'peer') this.peerCb(m.state === 'present');
      else if (m.t === 'err' && typeof m.code === 'string') err = m.code;
    };
    s.onclose = (ev) => {
      if (s !== this.sock) return;
      this.sock = null;
      this.onSockClosed(ev.code, ev.reason, err, full);
    };
    s.onerror = () => undefined; // a close always follows
  }

  private onJoined(peer: boolean, resume: string): void {
    this.clock.clearTimeout(this.attemptTimer);
    this.resume = resume;
    this.rejoinOpened = false;
    this.roleTakenSince = -1;
    this.joined = true;
    this.fullJoin = false;
    this.attempt = 0;
    const wasFirst = !this.everJoined;
    this.everJoined = true;
    for (const m of this.queue.splice(0)) this.sock?.send(JSON.stringify(m));
    if (wasFirst) {
      this.first?.resolve({ peerPresent: peer });
      this.first = null;
    } else this.peerCb(peer);
  }

  private finish(code: number, reason: string): void {
    this.ended = true;
    this.queue = [];
    this.closedCb(code, reason);
  }

  private onSockClosed(code: number, reason: string, err: string | undefined, wasFull: boolean): void {
    this.joined = false;
    this.clock.clearTimeout(this.attemptTimer);
    if (this.ended) return;
    if (!this.everJoined) {
      this.ended = true;
      this.first?.reject(
        new AppError(closeToErrorCode(code, err ?? (reason === 'slot_closed' ? reason : undefined))),
      );
      this.first = null;
      return;
    }
    // replaced by a newer socket of ours (Q48): another tab owns the slot now, never fight it
    if (code === 1000 && (reason === 'replaced' || reason === 'slot_closed')) {
      this.finish(code, reason);
      return;
    }
    if (wasFull && (code === 4004 || err === 'slot_not_found')) {
      this.finish(4004, 'session_lost');
      return;
    }
    if (code === 4009 && wasFull && this.rejoinOpened) {
      // our own dead rejoin socket may still hold the role server-side (Q63)
      if (this.roleTakenSince < 0) this.roleTakenSince = this.clock.now();
      const limit = Math.min(P.signalling.resumeTokenTtlMs, ROLE_TAKEN_RETRY_TOTAL_MS);
      if (this.clock.now() - this.roleTakenSince < limit) {
        this.timer = this.clock.setTimeout(() => {
          this.open();
        }, ROLE_TAKEN_RETRY_MS);
        return;
      }
    }
    if (code === 4001 || code === 4004 || code === 4009) {
      this.finish(code, reason);
      return;
    }
    if (err === 'bad_token') this.fullJoin = true;
    const delay = REJOIN_BACKOFF_MS[this.attempt];
    if (delay === undefined) {
      this.finish(code, reason);
      return;
    }
    this.attempt++;
    this.timer = this.clock.setTimeout(() => {
      this.open();
    }, delay);
  }
}

export class SeqGuard {
  private last = -1n;
  /** Throws ProtocolError('replay') unless seq is strictly greater than every committed seq. Does not record. */
  check(seq: bigint): void {
    if (seq <= this.last) throw new ProtocolError('replay');
  }
  /** Records seq as accepted. Call only after openSig succeeded for it. */
  commit(seq: bigint): void {
    if (seq > this.last) this.last = seq;
  }
}

const opens = new WeakMap<SeqGuard, Promise<void>>();

export async function openSealedSig(
  o: { key: Uint8Array; slotId: Uint8Array; dirTag: DirTag; guard: SeqGuard },
  d: string,
): Promise<SealedSigMessage> {
  // kind byte first: a kind 0 payload must not reach the plain-message parser (it would say bad_message)
  if (b64uDecode(d)[0] !== 1) throw new ProtocolError('bad_kind');
  const f = decodeSig(d);
  if (f.kind !== 1) throw new ProtocolError('bad_kind');
  // WebCrypto may finish out of order, so opens on one guard run one at a time in arrival order (9 then 4: 4 is a replay).
  // The chain never rejects, so a failed open cannot poison later ones; nothing is committed before openSig succeeds.
  const prev = opens.get(o.guard) ?? Promise.resolve();
  const run = prev.then(async () => {
    o.guard.check(f.seq);
    const msg = await openSig(o.key, o.slotId, o.dirTag, f.seq, f.ct);
    o.guard.commit(f.seq);
    return msg;
  });
  opens.set(
    o.guard,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}
