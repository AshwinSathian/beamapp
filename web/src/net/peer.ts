// PeerLink (frontend.md 4) and its pure connection policy (engine.md 7). The policy functions are exported and
// unit-tested; PeerLink wires them to RTCPeerConnection and is covered by e2e.
//
// Policy (engine.md 7):
//   - ICE starts with STUN_SERVERS only.
//   - requestRelay: not yet requested, and either ICE is 'failed', or the answer was applied at least
//     transfer.turnFallbackAfterMs (2500 ms) ago and ICE is not 'connected'/'completed'.
//   - 'disconnected' for more than DISCONNECTED_RESTART_MS (strictly) and no restart at or after that
//     disconnection (restartedAt < disconnectedSince or null) -> restartIce (sender only; the receiver never
//     restarts). Applies whether or not relay was requested.
//   - 'failed' with relay requested but no restart yet: 'none' (the relay flow is already restarting ICE).
//   - 'failed' after a restart -> rebuild (sender only): new RTCPeerConnection + data channel, engines resume.
//     A rebuild counts as a restart, so a rebuilt connection that fails is rebuilt again.
//   - No relay (TURN fetch refused) is fatal only while nothing else can carry the transfer: the channel never
//     connected and ICE is 'new' or 'failed'. Otherwise the error is held, ICE keeps going on STUN, and it is
//     reported if ICE fails before it ever connected (engine.md 7 rule 3 asks for TURN; it does not make its
//     absence end a working or recoverable connection).
//   - Sender: an answer with no offer outstanding, or one carrying a fingerprint from an earlier connection,
//     is dropped (it answers an offer this connection never made).
//   - Otherwise 'none'.
//   - TURN URLs on port 53 are dropped (browsers block it; Cloudflare lists it).
//   - The Direct/Relayed tag comes from the selected candidate pair: relay on either side -> 'relayed'.
//     The first value is reported at once; later changes only after being stable for PATH_DEBOUNCE_MS.
//
// Privacy: SDP, candidates, addresses and keys are never logged. SDP and ICE cross signalling only as
// SealedSigMessage; the caller seals and opens them in the crypto worker (rpc.ts sealSig / openSig). Every
// error that leaves PeerLink (handleSignal rejection, onError) is an AppError: browser exceptions can quote
// SDP or candidate lines, so they are mapped to 'connect_failed' and never passed through.
import { P } from '../engine/params';
import { AppError } from '../flows/errors';
import type { Clock } from '../engine/io';
import type { IceInit, SealedSigMessage } from '../engine/messages';

export const STUN_SERVERS: readonly IceServerInit[] = [{ urls: 'stun:stun.cloudflare.com:3478' }];
export const DISCONNECTED_RESTART_MS = 5000;
export const PATH_DEBOUNCE_MS = 2000;

export interface IceServerInit {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export type IceState = 'new' | 'checking' | 'connected' | 'completed' | 'disconnected' | 'failed' | 'closed';
export type IceAction = 'none' | 'requestRelay' | 'restartIce' | 'rebuild';

export interface IcePolicyState {
  role: 's' | 'r';
  iceState: IceState;
  /** clock.now() when the remote answer (sender) or local answer (receiver) was applied; null before. */
  answerAppliedAt: number | null;
  relayRequested: boolean;
  /** clock.now() when ICE last entered 'disconnected'; null when not disconnected. */
  disconnectedSince: number | null;
  /** clock.now() of the last restartIce(); null if never. */
  restartedAt: number | null;
}

export function nextIceAction(s: IcePolicyState, now: number): IceAction {
  if (s.iceState === 'closed') return 'none';
  if (s.iceState === 'failed') {
    if (s.restartedAt !== null) return s.role === 's' ? 'rebuild' : 'none';
    return s.relayRequested ? 'none' : 'requestRelay';
  }
  if (
    s.role === 's' &&
    s.iceState === 'disconnected' &&
    s.disconnectedSince !== null &&
    now - s.disconnectedSince > DISCONNECTED_RESTART_MS &&
    (s.restartedAt === null || s.restartedAt < s.disconnectedSince)
  )
    return 'restartIce';
  if (
    !s.relayRequested &&
    s.answerAppliedAt !== null &&
    s.iceState !== 'connected' &&
    s.iceState !== 'completed' &&
    now - s.answerAppliedAt >= P.transfer.turnFallbackAfterMs
  )
    return 'requestRelay';
  return 'none';
}

const URL_PORT = /^[a-z]+:(?:\[[^\]]*\]|[^:/?]*)(?::(\d+))?/i;
const urlPort53 = (u: string): boolean => URL_PORT.exec(u)?.[1] === '53';

/** Drops every URL whose port is 53 and every server left with no URLs. Preserves order. */
export function filterIceServers(list: readonly IceServerInit[]): IceServerInit[] {
  const out: IceServerInit[] = [];
  for (const s of list) {
    if (typeof s.urls === 'string') {
      if (!urlPort53(s.urls)) out.push(s);
      continue;
    }
    const urls = s.urls.filter((u) => !urlPort53(u));
    if (urls.length > 0) out.push({ ...s, urls });
  }
  return out;
}

/** A stats entry as found in an RTCStatsReport (only the fields used here). */
export interface StatLike {
  type: string;
  id: string;
  selectedCandidatePairId?: string;
  localCandidateId?: string;
  remoteCandidateId?: string;
  candidateType?: string;
  state?: string;
  nominated?: boolean;
  selected?: boolean;
}

/**
 * Selected pair: the transport's selectedCandidatePairId if present; else a candidate-pair with selected=true
 * (Firefox); else a nominated, succeeded candidate-pair. Relay on either candidate -> 'relayed', else 'direct';
 * no selected pair -> null.
 */
export function pathFromStats(report: ReadonlyMap<string, StatLike>): 'direct' | 'relayed' | null {
  const all = [...report.values()];
  const selId = all.find((x) => x.type === 'transport' && x.selectedCandidatePairId)?.selectedCandidatePairId;
  const pair =
    (selId !== undefined ? report.get(selId) : undefined) ??
    all.find((x) => x.type === 'candidate-pair' && x.selected === true) ??
    all.find((x) => x.type === 'candidate-pair' && x.nominated === true && x.state === 'succeeded');
  if (!pair) return null;
  const t = (id?: string) => (id !== undefined ? report.get(id)?.candidateType : undefined);
  return t(pair.localCandidateId) === 'relay' || t(pair.remoteCandidateId) === 'relay' ? 'relayed' : 'direct';
}

/** Reports the first value at once; afterwards a new value only after it stayed unchanged for `ms`. */
export class PathDebouncer {
  readonly #clock: Clock;
  readonly #ms: number;
  #cb: ((p: 'direct' | 'relayed') => void) | undefined;
  #shown: 'direct' | 'relayed' | undefined;
  #pending: 'direct' | 'relayed' | undefined;
  #timer: unknown;
  constructor(clock: Clock, ms: number = PATH_DEBOUNCE_MS) {
    this.#clock = clock;
    this.#ms = ms;
  }
  push(p: 'direct' | 'relayed'): void {
    if (this.#shown === undefined) {
      this.#shown = p;
      this.#cb?.(p);
      return;
    }
    if (p === this.#shown) {
      this.#drop();
      return;
    }
    if (this.#pending === p) return; // already counting down for this value
    this.#drop();
    this.#pending = p;
    this.#timer = this.#clock.setTimeout(() => {
      this.#timer = undefined;
      this.#pending = undefined;
      this.#shown = p;
      this.#cb?.(p);
    }, this.#ms);
  }
  onChange(cb: (p: 'direct' | 'relayed') => void): void {
    this.#cb = cb;
  }
  /** No callback fires after this. */
  stop(): void {
    this.#drop();
    this.#cb = undefined;
  }
  #drop(): void {
    if (this.#timer !== undefined) this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#pending = undefined;
  }
}

export interface PeerLinkOptions {
  role: 's' | 'r';
  sendSignal: (msg: SealedSigMessage) => void;
  fetchTurn: () => Promise<IceServerInit[]>;
  clock?: Clock;
  /** Defaults to globalThis.RTCPeerConnection; absence -> AppError('webrtc_unavailable'). */
  RTCPeerConnection?: typeof RTCPeerConnection;
}

const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (cb, ms) => setTimeout(cb, ms),
  clearTimeout: (h) => {
    clearTimeout(h as ReturnType<typeof setTimeout>);
  },
};

const MAX_PENDING_ICE = 300;

const sessionId = (sdp: string | undefined): string | null => /^o=\S+ (\S+)/m.exec(sdp ?? '')?.[1] ?? null;

const fingerprint = (sdp: string | undefined): string | null =>
  /^a=fingerprint:(\S+ \S+)/m.exec(sdp ?? '')?.[1] ?? null;

export class PeerLink {
  readonly #o: PeerLinkOptions;
  readonly #clock: Clock;
  readonly #RTC: typeof RTCPeerConnection;
  readonly #debounce: PathDebouncer;
  #pc: RTCPeerConnection | undefined;
  #servers: IceServerInit[] = [...STUN_SERVERS];
  #iceState: IceState = 'new';
  #answerAppliedAt: number | null = null;
  #relayRequested = false;
  #disconnectedSince: number | null = null;
  #restartedAt: number | null = null;
  #hasRemote = false;
  #remoteFp: string | null = null;
  #pendingIce: (IceInit | null)[] = [];
  #timer: unknown;
  #chain: Promise<void> = Promise.resolve();
  #closed = false;
  #opened = false;
  #resolveChannel!: (dc: RTCDataChannel) => void;
  readonly #channel: Promise<RTCDataChannel>;
  #onRebuilt: ((dc: RTCDataChannel) => void) | undefined;
  #onError: ((e: Error) => void) | undefined;
  #earlyError: Error | undefined; // raised before onError was registered; delivered on registration
  #rejectChannel!: (e: Error) => void;
  #gotChannel = false; // receiver: the single remote data channel of this pc has been seen
  #remoteSid: string | null = null;
  #everConnected = false; // ICE reached connected/completed at least once on this link
  #relayError: AppError | undefined; // TURN refused while ICE could still connect without it
  #staleFp: string | null = null; // sender: remote fingerprint of the connection last rebuilt away

  constructor(o: PeerLinkOptions) {
    const RTC =
      o.RTCPeerConnection ??
      (globalThis as { RTCPeerConnection?: typeof RTCPeerConnection }).RTCPeerConnection;
    if (!RTC) throw new AppError('webrtc_unavailable');
    this.#o = o;
    this.#RTC = RTC;
    this.#clock = o.clock ?? realClock;
    this.#debounce = new PathDebouncer(this.#clock);
    this.#channel = new Promise((res, rej) => {
      this.#resolveChannel = res;
      this.#rejectChannel = rej;
    });
    this.#channel.catch(() => undefined); // a never-awaited rejection must not be unhandled
    // Test builds only (docs/testing.md 3, scenario 8): drive the real rebuild path that ICE `failed` after a
    // restart would take, because headless browsers cannot make loopback ICE fail. Dead code in production.
    if (import.meta.env.VITE_BEAM_TEST === '1' && o.role === 's')
      (globalThis as { __beamTest?: Record<string, unknown> }).__beamTest = {
        rebuild: () => this.#run(() => this.#rebuild()),
      };
  }

  get channel(): Promise<RTCDataChannel> {
    return this.#channel;
  }
  onPath(cb: (p: 'direct' | 'relayed') => void): void {
    this.#debounce.onChange(cb);
  }
  onRebuilt(cb: (dc: RTCDataChannel) => void): void {
    this.#onRebuilt = cb;
  }
  /** Failures of timer-driven work (TURN fetch, restart, rebuild) arrive here; they carry an ErrorCode. */
  onError(cb: (e: Error) => void): void {
    this.#onError = cb;
    if (this.#earlyError) {
      const e = this.#earlyError;
      this.#earlyError = undefined;
      cb(e);
    }
  }

  start(): Promise<void> {
    return this.#run(async () => {
      this.#build();
      if (this.#o.role === 's') await this.#offer();
    });
  }

  handleSignal(msg: SealedSigMessage): Promise<void> {
    return this.#run(async () => {
      if (msg.type === 'needRelay') return this.#relay(false);
      if (msg.type === 'ice') return this.#addIce(msg.candidate);
      if (msg.type !== 'sdp') return;
      if (msg.sdp.type === 'offer' && this.#o.role === 'r') return this.#answer(msg.sdp);
      if (msg.sdp.type === 'answer' && this.#o.role === 's' && this.#pc) return this.#applyAnswer(msg.sdp);
    });
  }

  close(): void {
    this.#closed = true;
    this.#stopTimer();
    this.#debounce.stop();
    this.#rejectChannel(new AppError('connect_failed'));
    const pc = this.#pc;
    this.#pc = undefined;
    pc?.close();
  }

  // ---- internals ----

  /** Serialises signalling work so an ice message cannot overtake the sdp before it. */
  #run(fn: () => Promise<void>): Promise<void> {
    const p = this.#chain
      .then(() => (this.#closed ? undefined : fn()))
      .catch((e: unknown) => {
        throw e instanceof AppError ? e : new AppError('connect_failed');
      });
    this.#chain = p.catch(() => undefined);
    return p;
  }

  #fail(e: unknown): void {
    const err = e instanceof AppError ? e : new AppError('connect_failed');
    if (this.#onError) this.#onError(err);
    else this.#earlyError ??= err;
    this.close();
  }

  #build(): RTCPeerConnection {
    if (this.#o.role === 's' && this.#remoteFp !== null) this.#staleFp = this.#remoteFp;
    this.#pc?.close();
    this.#stopTimer();
    this.#iceState = 'new';
    this.#answerAppliedAt = null;
    this.#disconnectedSince = null;
    this.#restartedAt = null;
    this.#hasRemote = false;
    this.#remoteFp = null;
    this.#remoteSid = null;
    this.#gotChannel = false;
    this.#pendingIce = [];
    const pc = new this.#RTC({ iceServers: this.#servers });
    this.#pc = pc;
    pc.onicecandidate = (e) => {
      if (this.#pc !== pc) return;
      // null = end of candidates (protocol.md 3.2); toJSON keeps only the four IceInit fields
      this.#o.sendSignal({ type: 'ice', candidate: e.candidate ? e.candidate.toJSON() : null });
    };
    pc.oniceconnectionstatechange = () => {
      if (this.#pc === pc) this.#onIceState(pc.iceConnectionState);
    };
    pc.ondatachannel = (e) => {
      if (this.#pc !== pc || this.#o.role !== 'r') return;
      const dc = e.channel;
      // protocol.md 4: exactly one channel, label 'beam', ordered, fully reliable
      if (
        this.#gotChannel ||
        dc.label !== 'beam' ||
        !dc.ordered ||
        dc.maxRetransmits != null ||
        dc.maxPacketLifeTime != null
      ) {
        dc.close();
        this.#fail(new AppError('connect_failed'));
        return;
      }
      this.#gotChannel = true;
      this.#adopt(dc);
    };
    if (this.#o.role === 's') {
      this.#adopt(pc.createDataChannel('beam', { ordered: true }));
    }
    return pc;
  }

  #adopt(dc: RTCDataChannel): void {
    const pc = this.#pc;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = P.transfer.sendResumeBufferedBytes;
    const onOpen = () => {
      if (this.#pc !== pc || this.#closed) return;
      const max = pc?.sctp?.maxMessageSize;
      if (max !== undefined && max < P.frame.maxMessage) {
        this.#fail(new AppError('connect_failed'));
        return;
      }
      if (this.#opened) this.#onRebuilt?.(dc);
      else {
        this.#opened = true;
        this.#resolveChannel(dc);
      }
    };
    if (dc.readyState === 'open') onOpen();
    else dc.addEventListener('open', onOpen, { once: true });
  }

  async #offer(): Promise<void> {
    const pc = this.#pc;
    if (!pc) return;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.#o.sendSignal({ type: 'sdp', sdp: { type: 'offer', sdp: offer.sdp ?? '' } });
  }

  async #applyAnswer(sdp: { sdp?: string }): Promise<void> {
    const pc = this.#pc;
    const fp = fingerprint(sdp.sdp);
    if (!pc || pc.signalingState === 'stable' || (fp !== null && fp === this.#staleFp)) return;
    await pc.setRemoteDescription({ type: 'answer', sdp: sdp.sdp ?? '' });
    this.#remoteFp = fp ?? this.#remoteFp;
    this.#answerApplied();
    await this.#flushIce();
  }

  async #answer(sdp: { sdp?: string }): Promise<void> {
    const fp = fingerprint(sdp.sdp);
    const sid = sessionId(sdp.sdp);
    // A new certificate or o= session id (JSEP keeps it across renegotiation) means the sender rebuilt its
    // connection: start over on a fresh RTCPeerConnection.
    if (
      (this.#remoteFp !== null && fp !== null && fp !== this.#remoteFp) ||
      (this.#remoteSid !== null && sid !== null && sid !== this.#remoteSid)
    )
      this.#build();
    this.#remoteFp = fp ?? this.#remoteFp;
    this.#remoteSid = sid ?? this.#remoteSid;
    const pc = this.#pc ?? this.#build();
    await pc.setRemoteDescription({ type: 'offer', sdp: sdp.sdp ?? '' });
    this.#hasRemote = true;
    await this.#flushIce();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    this.#o.sendSignal({ type: 'sdp', sdp: { type: 'answer', sdp: answer.sdp ?? '' } });
    this.#answerApplied();
  }

  async #flushIce(): Promise<void> {
    this.#hasRemote = true;
    const q = this.#pendingIce;
    this.#pendingIce = [];
    for (const c of q) await this.#tryIce(c);
  }

  /** One stale or malformed candidate must not abort the handshake; its error text may quote an address. */
  async #tryIce(c: IceInit | null): Promise<void> {
    try {
      await this.#pc?.addIceCandidate(c);
    } catch {
      /* ignored */
    }
  }

  async #addIce(c: IceInit | null): Promise<void> {
    if (!this.#pc) return;
    if (!this.#hasRemote) {
      if (this.#pendingIce.length < MAX_PENDING_ICE) this.#pendingIce.push(c);
    } else await this.#tryIce(c);
  }

  #answerApplied(): void {
    // Relay fallback clock starts only on the first answer of a connection (engine.md 7 rule 2)
    if (this.#answerAppliedAt === null) {
      this.#answerAppliedAt = this.#clock.now();
      this.#schedule(P.transfer.turnFallbackAfterMs);
    }
  }

  #onIceState(s: IceState): void {
    this.#iceState = s;
    if (s === 'disconnected') {
      this.#disconnectedSince ??= this.#clock.now();
      this.#schedule(DISCONNECTED_RESTART_MS + 1);
      return;
    }
    this.#disconnectedSince = null;
    if (s === 'connected' || s === 'completed') {
      this.#everConnected = true;
      this.#samplePath();
    } else if (s === 'failed') this.#evaluate();
  }

  #schedule(ms: number): void {
    this.#stopTimer();
    this.#timer = this.#clock.setTimeout(() => {
      this.#timer = undefined;
      this.#evaluate();
    }, ms);
  }
  #stopTimer(): void {
    if (this.#timer !== undefined) this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #evaluate(): void {
    if (this.#closed || !this.#pc) return;
    const action = nextIceAction(
      {
        role: this.#o.role,
        iceState: this.#iceState,
        answerAppliedAt: this.#answerAppliedAt,
        relayRequested: this.#relayRequested,
        disconnectedSince: this.#disconnectedSince,
        restartedAt: this.#restartedAt,
      },
      this.#clock.now(),
    );
    if (action === 'none') {
      if (this.#iceState === 'failed' && this.#relayError) this.#noRelayFailed(this.#relayError);
      return;
    }
    void this.#run(async () => {
      if (action === 'requestRelay') await this.#relay(true);
      else if (action === 'restartIce') await this.#restart();
      else await this.#rebuild();
    }).catch((e: unknown) => {
      this.#fail(e);
    });
  }

  /** engine.md 7 rule 3: once per side. `local` = we decided (tell the peer); else the peer told us. */
  async #relay(local: boolean): Promise<void> {
    const pc = this.#pc;
    if (this.#relayRequested || !pc) return;
    this.#relayRequested = true;
    if (local) this.#o.sendSignal({ type: 'needRelay' });
    let turn: IceServerInit[];
    try {
      turn = await this.#o.fetchTurn(); // api.turn: only here, never earlier
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError('connect_failed');
      if (!this.#everConnected && (this.#iceState === 'new' || this.#iceState === 'failed')) throw err;
      this.#relayError = err;
      if (this.#iceState === 'failed') this.#noRelayFailed(err);
      return;
    }
    this.#servers = [...STUN_SERVERS, ...filterIceServers(turn)];
    if (this.#closed) return;
    pc.setConfiguration({ iceServers: this.#servers });
    if (this.#o.role === 's') await this.#restart();
  }

  /** ICE failed with no relay to fall back on: if it never connected, report; else the sender restarts. */
  #noRelayFailed(err: AppError): void {
    if (!this.#everConnected) {
      this.#fail(err);
      return;
    }
    if (this.#o.role !== 's' || this.#restartedAt !== null) return;
    void this.#run(() => this.#restart()).catch((e: unknown) => {
      this.#fail(e);
    });
  }

  async #restart(): Promise<void> {
    if (!this.#pc) return;
    this.#restartedAt = this.#clock.now();
    this.#pc.restartIce();
    await this.#offer();
  }

  async #rebuild(): Promise<void> {
    this.#build();
    this.#restartedAt = this.#clock.now();
    await this.#offer();
  }

  #samplePath(): void {
    const pc = this.#pc;
    if (!pc) return;
    void pc
      .getStats()
      .then((r) => {
        const p = pathFromStats(r);
        if (p && this.#pc === pc) this.#debounce.push(p);
      })
      .catch(() => undefined); // the tag is cosmetic; a stats failure must not break the transfer
  }
}
