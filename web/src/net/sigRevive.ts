// After a joined session, SignallingClient gives up once its rejoin schedule (REJOIN_BACKOFF_MS, about 7.75 s
// offline) is spent. A transfer whose data channel is still open outlives that (architecture.md 4), but it needs
// signalling again to restart or rebuild the connection (audit N2). `reviving` keeps one logical client: when the
// inner client gives up for a network reason and keepAlive() holds, it opens a new client (a full join with the
// slot token) with the same callbacks, at the slowest backoff step, until one joins or keepAlive() fails. Sends
// made meanwhile queue in the new client. Fatal closes (protocol, slot gone, role taken, replaced) pass through.
// A fresh client's join meets 4009 role_taken while the server still holds the dead socket (until its ping and
// pong time out), so role_taken is retried for ROLE_TAKEN_RETRY_TOTAL_MS from the first one, as signalling.ts
// does after a rejoin (Q63). Sends still queued in a client that gives up are dropped with it, and are not
// replayed: sealed messages carry a seq the peer refuses twice. The connection recovers through PeerLink's next
// restart or rebuild offer, which goes out on the revived client.
import type { Clock } from '../engine/io';
import { AppError } from '../flows/errors';
import { REJOIN_BACKOFF_MS, ROLE_TAKEN_RETRY_TOTAL_MS, type SignallingClient } from './signalling';

export type Sig = Pick<
  SignallingClient,
  'connect' | 'send' | 'onMessage' | 'onPeer' | 'onClosed' | 'markActive' | 'bye'
>;

const REVIVE_MS = REJOIN_BACKOFF_MS[REJOIN_BACKOFF_MS.length - 1] ?? 4000;

const fatal = (code: number, reason: string): boolean =>
  code === 4001 ||
  code === 4004 ||
  code === 4009 ||
  reason === 'replaced' ||
  reason === 'slot_closed' ||
  reason === 'session_lost';

const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (cb, ms) => setTimeout(cb, ms),
  clearTimeout: (h) => {
    clearTimeout(h as ReturnType<typeof setTimeout>);
  },
};

export function reviving(make: () => Sig, keepAlive: () => boolean, clock: Clock = realClock): Sig {
  let cur = make();
  let ended = false;
  let timer: unknown;
  let roleTakenSince = -1;
  let msgCb: (d: string) => void = () => undefined;
  let peerCb: (present: boolean) => void = () => undefined;
  let closedCb: (code: number, reason: string) => void = () => undefined;

  const end = (code: number, reason: string): void => {
    ended = true;
    closedCb(code, reason);
  };
  const revive = (): void => {
    const c = make();
    wire(c);
    cur = c;
    timer = clock.setTimeout(() => {
      timer = undefined;
      if (ended || c !== cur) return;
      c.connect().then(
        ({ peerPresent }) => {
          roleTakenSince = -1;
          if (c === cur && !ended) peerCb(peerPresent);
        },
        (e: unknown) => {
          if (c !== cur || ended) return;
          const code = e instanceof AppError ? e.code : 'unexpected';
          if (code === 'already_claimed' && roleTakenSince < 0) roleTakenSince = clock.now();
          const retry =
            code === 'host_offline' ||
            (code === 'already_claimed' && clock.now() - roleTakenSince < ROLE_TAKEN_RETRY_TOTAL_MS);
          if (retry && keepAlive()) revive();
          // slot_not_found: the server lost the slot (it restarted)
          else if (code === 'slot_not_found') end(4004, 'session_lost');
          else end(1006, '');
        },
      );
    }, REVIVE_MS);
  };
  // Callbacks reach a client only when registered (a client may deliver queued messages at registration), so the
  // first client gets each one as the caller registers it, and a revived client gets all of them at once.
  const onMsg = (c: Sig): void => {
    c.onMessage((d) => {
      if (c === cur) msgCb(d);
    });
  };
  const onPeer = (c: Sig): void => {
    c.onPeer((p) => {
      if (c === cur) peerCb(p);
    });
  };
  const onClosed = (c: Sig): void => {
    c.onClosed((code, reason) => {
      if (c !== cur || ended) return;
      if (fatal(code, reason) || !keepAlive()) end(code, reason);
      else revive();
    });
  };
  const wire = (c: Sig): void => {
    onMsg(c);
    onPeer(c);
    onClosed(c);
  };

  return {
    connect: () => cur.connect(),
    send: (d) => {
      cur.send(d);
    },
    markActive: () => {
      cur.markActive();
    },
    bye: (reason) => {
      ended = true;
      clock.clearTimeout(timer);
      cur.bye(reason);
    },
    onMessage: (cb) => {
      msgCb = cb;
      onMsg(cur);
    },
    onPeer: (cb) => {
      peerCb = cb;
      onPeer(cur);
    },
    onClosed: (cb) => {
      closedCb = cb;
      onClosed(cur);
    },
  };
}
