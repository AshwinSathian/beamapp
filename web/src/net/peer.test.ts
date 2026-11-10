// Contract tests for the pure connection policy in peer.ts (NET-PEER). PeerLink itself is covered by e2e.
import { describe, expect, it } from 'vitest';
import {
  DISCONNECTED_RESTART_MS,
  PATH_DEBOUNCE_MS,
  PathDebouncer,
  STUN_SERVERS,
  filterIceServers,
  nextIceAction,
  pathFromStats,
  type IcePolicyState,
  type StatLike,
} from './peer';
import { FakeClock } from '../engine/testing/loopback';
import { P } from '../engine/params';

const base: IcePolicyState = {
  role: 's',
  iceState: 'checking',
  answerAppliedAt: 1000,
  relayRequested: false,
  disconnectedSince: null,
  restartedAt: null,
};

describe('constants', () => {
  it('STUN only at start, Cloudflare STUN', () => {
    expect(STUN_SERVERS).toEqual([{ urls: 'stun:stun.cloudflare.com:3478' }]);
  });
  it('timing constants', () => {
    expect(P.transfer.turnFallbackAfterMs).toBe(2500);
    expect(DISCONNECTED_RESTART_MS).toBe(5000);
    expect(PATH_DEBOUNCE_MS).toBe(2000);
  });
});

describe('nextIceAction', () => {
  const T = P.transfer.turnFallbackAfterMs;
  it.each<[string, Partial<IcePolicyState>, number, string]>([
    ['before the answer nothing happens', { answerAppliedAt: null }, 99_999, 'none'],
    ['checking just under the fallback time', {}, 1000 + T - 1, 'none'],
    ['checking at the fallback time', {}, 1000 + T, 'requestRelay'],
    ['new at the fallback time', { iceState: 'new' }, 1000 + T, 'requestRelay'],
    ['connected never asks for relay', { iceState: 'connected' }, 1000 + T * 10, 'none'],
    ['completed never asks for relay', { iceState: 'completed' }, 1000 + T * 10, 'none'],
    ['failed early asks for relay at once', { iceState: 'failed' }, 1001, 'requestRelay'],
    [
      'failed before the answer asks for relay',
      { iceState: 'failed', answerAppliedAt: null },
      0,
      'requestRelay',
    ],
    ['relay already requested: no second request', { relayRequested: true }, 1000 + T * 10, 'none'],
    [
      'disconnected over 5 s after relay: sender restarts',
      { relayRequested: true, iceState: 'disconnected', disconnectedSince: 5000 },
      5000 + DISCONNECTED_RESTART_MS + 1,
      'restartIce',
    ],
    [
      'disconnected over 5 s on a direct path: sender restarts',
      { iceState: 'disconnected', disconnectedSince: 5000 },
      5000 + DISCONNECTED_RESTART_MS + 1,
      'restartIce',
    ],
    [
      'failed while the relay restart is under way: wait',
      { relayRequested: true, iceState: 'failed' },
      9000,
      'none',
    ],
    [
      'disconnected exactly 5 s: not yet',
      { relayRequested: true, iceState: 'disconnected', disconnectedSince: 5000 },
      5000 + DISCONNECTED_RESTART_MS,
      'none',
    ],
    [
      'disconnected but already restarted since: wait',
      { relayRequested: true, iceState: 'disconnected', disconnectedSince: 5000, restartedAt: 6000 },
      20_000,
      'none',
    ],
    [
      'receiver never restarts',
      { role: 'r', relayRequested: true, iceState: 'disconnected', disconnectedSince: 5000 },
      20_000,
      'none',
    ],
    [
      'failed after a restart: sender rebuilds',
      { relayRequested: true, iceState: 'failed', restartedAt: 6000 },
      7000,
      'rebuild',
    ],
    [
      'failed after a restart: receiver waits',
      { role: 'r', relayRequested: true, iceState: 'failed', restartedAt: 6000 },
      7000,
      'none',
    ],
    ['closed: nothing', { iceState: 'closed' }, 99_999, 'none'],
  ])('%s', (_name, patch, now, want) => {
    expect(nextIceAction({ ...base, ...patch }, now)).toBe(want);
  });
});

describe('filterIceServers', () => {
  it('drops port-53 URLs and empty servers, keeps order and credentials', () => {
    const out = filterIceServers([
      { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] },
      {
        urls: [
          'turn:turn.cloudflare.com:3478?transport=udp',
          'turn:turn.cloudflare.com:53?transport=udp',
          'turns:turn.cloudflare.com:443?transport=tcp',
        ],
        username: 'u',
        credential: 'c',
      },
      { urls: 'turn:turn.cloudflare.com:53?transport=tcp', username: 'u', credential: 'c' },
    ]);
    expect(out).toEqual([
      { urls: ['stun:stun.cloudflare.com:3478'] },
      {
        urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'],
        username: 'u',
        credential: 'c',
      },
    ]);
  });
  it('does not drop ports that merely contain 53', () => {
    const urls = ['turn:t.example:5349?transport=tcp', 'turn:t.example:530', 'stun:t53.example:3478'];
    expect(filterIceServers([{ urls }])).toEqual([{ urls }]);
  });
  it('a string urls value stays a string', () => {
    expect(filterIceServers([{ urls: 'stun:a:3478' }])).toEqual([{ urls: 'stun:a:3478' }]);
  });
});

describe('pathFromStats', () => {
  const map = (xs: StatLike[]) => new Map(xs.map((x) => [x.id, x]));
  const cands = (local: string, remote: string): StatLike[] => [
    { type: 'local-candidate', id: 'L', candidateType: local },
    { type: 'remote-candidate', id: 'R', candidateType: remote },
  ];
  it('uses transport.selectedCandidatePairId', () => {
    expect(
      pathFromStats(
        map([
          { type: 'transport', id: 't', selectedCandidatePairId: 'p' },
          { type: 'candidate-pair', id: 'p', localCandidateId: 'L', remoteCandidateId: 'R' },
          ...cands('host', 'srflx'),
        ]),
      ),
    ).toBe('direct');
  });
  it('relay on the local side -> relayed', () => {
    expect(
      pathFromStats(
        map([
          { type: 'transport', id: 't', selectedCandidatePairId: 'p' },
          { type: 'candidate-pair', id: 'p', localCandidateId: 'L', remoteCandidateId: 'R' },
          ...cands('relay', 'host'),
        ]),
      ),
    ).toBe('relayed');
  });
  it('relay on the remote side -> relayed (Firefox selected flag)', () => {
    expect(
      pathFromStats(
        map([
          { type: 'candidate-pair', id: 'p', localCandidateId: 'L', remoteCandidateId: 'R', selected: true },
          ...cands('srflx', 'relay'),
        ]),
      ),
    ).toBe('relayed');
  });
  it('falls back to a nominated succeeded pair', () => {
    expect(
      pathFromStats(
        map([
          { type: 'candidate-pair', id: 'x', localCandidateId: 'L', remoteCandidateId: 'R', state: 'failed' },
          {
            type: 'candidate-pair',
            id: 'p',
            localCandidateId: 'L',
            remoteCandidateId: 'R',
            nominated: true,
            state: 'succeeded',
          },
          ...cands('host', 'host'),
        ]),
      ),
    ).toBe('direct');
  });
  it('no selected pair -> null', () => {
    expect(pathFromStats(map([...cands('host', 'host')]))).toBeNull();
  });
});

describe('PathDebouncer', () => {
  it('first value at once, later changes after 2 s of stability', () => {
    const clock = new FakeClock();
    const d = new PathDebouncer(clock);
    const seen: string[] = [];
    d.onChange((p) => seen.push(p));
    d.push('relayed');
    expect(seen).toEqual(['relayed']);
    d.push('direct');
    clock.advance(1999);
    expect(seen).toEqual(['relayed']);
    clock.advance(1);
    expect(seen).toEqual(['relayed', 'direct']);
  });
  it('flapping inside the window reports nothing; repeats are not re-reported', () => {
    const clock = new FakeClock();
    const d = new PathDebouncer(clock);
    const seen: string[] = [];
    d.onChange((p) => seen.push(p));
    d.push('direct');
    d.push('relayed');
    clock.advance(1000);
    d.push('direct');
    clock.advance(5000);
    d.push('direct');
    expect(seen).toEqual(['direct']);
  });
});
