// Browser wiring for SenderSession: the real Worker, SignallingClient, PeerLink and Wake Lock (SCR-SENDER).
import { deviceLabel } from '../app/deviceLabel';
import { readGlobals, detectEnv } from '../app/env';
import { WakeLockHolder, type WakeLockHost } from '../app/wakeLock';
import { ProtocolError } from '../engine/errors';
import { createApi } from '../net/api';
import { PeerLink } from '../net/peer';
import { SignallingClient } from '../net/signalling';
import { RpcPeer, watchWorker, type MainMethods, type RpcPort } from '../workers/rpc';
import type { SenderSession } from './sender.session.svelte';

type Env = ConstructorParameters<typeof SenderSession>[0];

// The sender never receives, so a sink call from the worker is a protocol error.
const noSinks: { [K in keyof MainMethods]: () => Promise<null> } = {
  sinkOpen: () => Promise.reject(new ProtocolError('bad_state')),
  sinkWrite: () => Promise.reject(new ProtocolError('bad_state')),
  sinkClose: () => Promise.reject(new ProtocolError('bad_state')),
  sinkAbort: () => Promise.reject(new ProtocolError('bad_state')),
};

export function browserSenderEnv(api: ReturnType<typeof createApi>): Env {
  const wl = (navigator as { wakeLock?: WakeLockHost }).wakeLock;
  return {
    api,
    origin: location.origin,
    build: import.meta.env.MODE,
    label: deviceLabel(navigator.userAgent),
    webrtc: detectEnv(readGlobals()).webrtc,
    newWorker: () => {
      const w = new Worker(new URL('../workers/crypto.worker.ts', import.meta.url), { type: 'module' });
      const rpc = new RpcPeer(w as unknown as RpcPort, noSinks);
      watchWorker(w, rpc);
      return {
        rpc,
        terminate: () => {
          w.terminate();
        },
      };
    },
    newSignalling: (o) => new SignallingClient(o),
    newPeer: (o) => new PeerLink(o),
    wakeLock: new WakeLockHolder(wl, document),
    randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
  };
}
