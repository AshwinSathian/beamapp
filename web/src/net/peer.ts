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
//   - Otherwise 'none'.
//   - TURN URLs on port 53 are dropped (browsers block it; Cloudflare lists it).
//   - The Direct/Relayed tag comes from the selected candidate pair: relay on either side -> 'relayed'.
//     The first value is reported at once; later changes only after being stable for PATH_DEBOUNCE_MS.
import type { Clock } from '../engine/io';
import type { SealedSigMessage } from '../engine/messages';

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
  throw new Error('not implemented: NET-PEER');
}

/** Drops every URL whose port is 53 and every server left with no URLs. Preserves order. */
export function filterIceServers(list: readonly IceServerInit[]): IceServerInit[] {
  throw new Error('not implemented: NET-PEER');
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
  throw new Error('not implemented: NET-PEER');
}

/** Reports the first value at once; afterwards a new value only after it stayed unchanged for `ms`. */
export class PathDebouncer {
  constructor(clock: Clock, ms: number = PATH_DEBOUNCE_MS) {
    throw new Error('not implemented: NET-PEER');
  }
  push(p: 'direct' | 'relayed'): void {
    throw new Error('not implemented: NET-PEER');
  }
  onChange(cb: (p: 'direct' | 'relayed') => void): void {
    throw new Error('not implemented: NET-PEER');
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

export class PeerLink {
  constructor(o: PeerLinkOptions) {
    throw new Error('not implemented: NET-PEER');
  }
  handleSignal(msg: SealedSigMessage): Promise<void> {
    throw new Error('not implemented: NET-PEER');
  }
  start(): Promise<void> {
    throw new Error('not implemented: NET-PEER');
  }
  get channel(): Promise<RTCDataChannel> {
    throw new Error('not implemented: NET-PEER');
  }
  onPath(cb: (p: 'direct' | 'relayed') => void): void {
    throw new Error('not implemented: NET-PEER');
  }
  onRebuilt(cb: (dc: RTCDataChannel) => void): void {
    throw new Error('not implemented: NET-PEER');
  }
  close(): void {
    throw new Error('not implemented: NET-PEER');
  }
}
