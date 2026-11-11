// Browser wiring for ReceiverSession: the real Worker, SignallingClient, PeerLink, Wake Lock, service-worker probe
// and the sinks' browser primitives (SCR-RECEIVER). Everything testable lives in receiver.deps.ts.
import { deviceLabel } from '../app/deviceLabel';
import { detectEnv, readGlobals } from '../app/env';
import { WakeLockHolder, type WakeLockHost } from '../app/wakeLock';
import type { Clock } from '../engine/io';
import { createApi } from '../net/api';
import { PeerLink } from '../net/peer';
import { SignallingClient } from '../net/signalling';
import { triggerDownload } from '../sinks/blob';
import { pickDirectory, pickSaveFile } from '../sinks/fsa';
import { detectCapabilities } from '../sinks/select';
import { SwStreamSink, newStreamId, type PortLike } from '../sinks/swstream';
import type { PageToWorker } from '../sw/streams';
import {
  RpcPeer,
  type MainEvents,
  type MainMethods,
  type RpcPort,
  type WorkerEvents,
  type WorkerMethods,
} from '../workers/rpc';
import type { ReceiverSessionEnv } from './receiver.session.svelte';

const clock: Clock = {
  now: () => Date.now(),
  setTimeout: (cb, ms) => setTimeout(cb, ms),
  clearTimeout: (h) => {
    clearTimeout(h as ReturnType<typeof setTimeout>);
  },
};

/** RTCPeerConnection exists AND can be built (a policy may allow the name and refuse the object, copy.md 7). */
function webrtcWorks(exists: boolean): boolean {
  if (!exists) return false;
  try {
    new RTCPeerConnection().close();
    return true;
  } catch {
    return false;
  }
}

/**
 * Read-back verification (sinks.md 6) hashes with BLAKE3 from hash-wasm, which is WebAssembly. security.md 4's
 * script-src has no 'wasm-unsafe-eval', so the browser refuses to compile it, here and on the sender's page: Verify
 * would fail mid-transfer and a feature test would itself raise a CSP violation. The option stays hidden until the
 * owner decides to allow it (docs/open-questions.md Q66); flip this once script-src allows WebAssembly.
 */
export const VERIFY_AFTER_SAVING = false;

/** A first visit has no controller until the worker claims the page; give it a moment (sinks.md 3). */
async function controller(): Promise<ServiceWorker | null> {
  if (!('serviceWorker' in navigator)) return null;
  const sw = navigator.serviceWorker;
  const ctl = (): ServiceWorker | null => sw.controller; // read through a call: TS would keep the null narrowing across awaits
  if (!ctl()) {
    await Promise.race([sw.ready, new Promise((r) => setTimeout(r, 2000))]).catch(() => undefined);
    if (!ctl()) {
      await new Promise<void>((r) => {
        const t = setTimeout(r, 500);
        sw.addEventListener(
          'controllerchange',
          () => {
            clearTimeout(t);
            r();
          },
          { once: true },
        );
      });
    }
  }
  return ctl();
}

/** Round trip to the worker: a global ping answered with a pong on the page's service-worker channel. */
function pingWorker(c: ServiceWorker): Promise<boolean> {
  return new Promise((resolve) => {
    const sw = navigator.serviceWorker;
    const on = (e: MessageEvent) => {
      if ((e.data as { t?: unknown } | null)?.t === 'pong') {
        sw.removeEventListener('message', on);
        resolve(true);
      }
    };
    sw.addEventListener('message', on);
    c.postMessage({ t: 'ping' } satisfies PageToWorker);
  });
}

export function browserReceiverEnv(
  api: ReturnType<typeof createApi>,
  route: { slotId: string; kLink: Uint8Array | null },
): ReceiverSessionEnv {
  const g = readGlobals();
  const env = detectEnv(g);
  // sinks.md 1: no `download` attribute on anchors counts as an in-app browser.
  const downloadsSupported = 'download' in HTMLAnchorElement.prototype;
  const wl = (navigator as { wakeLock?: WakeLockHost }).wakeLock;
  return {
    api,
    origin: location.origin,
    build: import.meta.env.MODE,
    label: deviceLabel(navigator.userAgent),
    slotId: route.slotId,
    kLink: route.kLink,
    inAppName: env.inAppName,
    inAppBrowser: env.inAppBrowser || !downloadsSupported,
    webrtc: webrtcWorks(env.webrtc),
    verifyAvailable: VERIFY_AFTER_SAVING,
    history,
    newWorker: (sinks) => {
      const w = new Worker(new URL('../workers/crypto.worker.ts', import.meta.url), { type: 'module' });
      return {
        rpc: new RpcPeer<MainMethods, WorkerMethods, MainEvents, WorkerEvents>(
          w as unknown as RpcPort,
          sinks,
        ),
        terminate: () => {
          w.terminate();
        },
      };
    },
    newSignalling: (o) => new SignallingClient(o),
    newPeer: (o) => new PeerLink(o),
    wakeLock: new WakeLockHolder(wl, document),
    caps: async () => {
      const c = await controller();
      return detectCapabilities({
        env,
        hasController: c !== null,
        pingWorker: () => (c ? pingWorker(c) : Promise.resolve(false)),
        downloadsSupported,
      });
    },
    sinks: {
      pickSaveFile,
      pickDirectory,
      openStream: async (filename, size) => {
        const c = await controller();
        if (!c) throw new Error('no service worker');
        const ch = new MessageChannel();
        return SwStreamSink.open({
          port: ch.port1 as unknown as PortLike,
          id: newStreamId(),
          filename,
          ...(size !== undefined && { size }),
          sendOpen: (msg) => {
            c.postMessage(msg, [ch.port2]);
          },
          // Production keepalive goes through the controller: only global-scope events extend a worker's life (Q51(7)).
          sendPing: () => {
            c.postMessage({ t: 'ping' } satisfies PageToWorker);
          },
          // A plain navigation, not `download=""`: Chrome sends download-attribute requests around the service worker
          // (the download then cancels), while Content-Disposition: attachment keeps the page where it is (Q66).
          startDownload: (url) => {
            const a = document.createElement('a');
            a.href = url;
            a.click();
          },
        });
      },
      download: (blob, name) => {
        triggerDownload(blob, name, clock);
      },
      ios: env.ios,
      now: () => new Date(),
    },
  };
}
