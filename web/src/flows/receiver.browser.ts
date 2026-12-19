// Browser wiring for ReceiverSession: the real Worker, SignallingClient, PeerLink, Wake Lock, service-worker probe
// and the sinks' browser primitives (SCR-RECEIVER). Everything testable lives in receiver.deps.ts.
import { deviceLabel } from '../app/deviceLabel';
import { detectEnv, readGlobals } from '../app/env';
import { streamStarting } from '../app/navGuard';
import { VERIFY_AFTER_SAVING } from '../app/verify';
import { WakeLockHolder, type WakeLockHost } from '../app/wakeLock';
import type { Clock } from '../engine/io';
import { createApi } from '../net/api';
import { PeerLink } from '../net/peer';
import { SignallingClient } from '../net/signalling';
import { triggerDownload } from '../sinks/blob';
import { OPFS_PROBE_TIMEOUT_MS, OpfsCaller, OpfsFileSink, probeOpfs, saveStagedFile } from '../sinks/opfs';
import type { OpfsDirLike } from '../sinks/opfsStore';
import { pickDirectory, pickSaveFile } from '../sinks/fsa';
import { detectCapabilities } from '../sinks/select';
import { SwStreamSink, newStreamId, type PortLike } from '../sinks/swstream';
import type { PageToWorker } from '../sw/streams';
import {
  RpcPeer,
  watchWorker,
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

/**
 * OPFS staging (sinks.md 1b, ADR-0010) is off until a manual Safari run passes. The owner can turn it on for one
 * device with localStorage['beam.opfs'] = '1'; nothing about it is in the URL or on the wire.
 */
export const OPFS_SINK_ENABLED = false as boolean; // widened so the opt-in below is not dead code
const opfsOptIn = (): boolean => {
  try {
    return OPFS_SINK_ENABLED || localStorage.getItem('beam.opfs') === '1';
  } catch {
    return OPFS_SINK_ENABLED; // storage blocked
  }
};
const newOpfsWorker = (): Worker =>
  new Worker(new URL('../workers/opfs.worker.ts', import.meta.url), { type: 'module' });
const opfsRoot = (): Promise<OpfsDirLike> =>
  navigator.storage.getDirectory() as Promise<unknown> as Promise<OpfsDirLike>;

/** Probe in a throwaway worker, then sweep leftovers while no staged file exists (page start). */
async function probeAndSweep(): Promise<boolean> {
  // Without Web Locks a sweep could delete another tab's file, so the sink stays off (sinks.md 1b).
  if (!('getDirectory' in navigator.storage) || typeof Worker === 'undefined' || !('locks' in navigator))
    return false;
  const w = newOpfsWorker();
  try {
    const port = w as unknown as PortLike;
    const ok = await probeOpfs(port, { timeoutMs: OPFS_PROBE_TIMEOUT_MS });
    if (ok) {
      // Best effort and bounded: a worker that dies after the probe must not hold up capability detection.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const bound = new Promise<void>((r) => {
        timer = setTimeout(r, OPFS_PROBE_TIMEOUT_MS);
      });
      await Promise.race([
        new OpfsCaller(port).call({ t: 'sweep' }).then(
          () => undefined,
          () => undefined,
        ),
        bound,
      ]);
      clearTimeout(timer);
    }
    return ok;
  } finally {
    w.terminate();
  }
}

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
      const rpc = new RpcPeer<MainMethods, WorkerMethods, MainEvents, WorkerEvents>(
        w as unknown as RpcPort,
        sinks,
      );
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
    caps: async () => {
      const c = await controller();
      return detectCapabilities({
        env,
        hasController: c !== null,
        pingWorker: () => (c ? pingWorker(c) : Promise.resolve(false)),
        downloadsSupported,
        opfsEnabled: opfsOptIn(),
        probeOpfs: probeAndSweep,
      });
    },
    saveFile: (file, name) => saveStagedFile(file, name),
    sinks: {
      pickSaveFile,
      pickDirectory,
      openStream: async (filename, size) => {
        const c = await controller();
        if (!c) throw new Error('no service worker');
        const ch = new MessageChannel();
        const id = newStreamId();
        return SwStreamSink.open({
          port: ch.port1 as unknown as PortLike,
          id,
          filename,
          ...(size !== undefined && { size }),
          sendOpen: (msg) => {
            c.postMessage(msg, [ch.port2]);
          },
          // Production keepalive goes through the controller: only global-scope events extend a worker's life (Q51(7)).
          // The worker answers on the stream's port (sinks.md 3), so a dead worker shows as missed pongs.
          sendPing: () => {
            c.postMessage({ t: 'ping', id } satisfies PageToWorker);
          },
          // A plain navigation, not `download=""`: Chrome sends download-attribute requests around the service worker
          // (the download then cancels), while Content-Disposition: attachment keeps the page where it is (Q66).
          startDownload: (url) => {
            const a = document.createElement('a');
            a.href = url;
            streamStarting();
            a.click();
          },
        });
      },
      download: (blob, name) => {
        triggerDownload(blob, name, clock);
      },
      openOpfs: async (size) => {
        const w = newOpfsWorker();
        // A dead worker (crash, failed script load) would leave a call pending forever: answer it with an error.
        let gone = false;
        const answerErr = (): void => {
          w.onmessage?.({ data: { t: 'err', code: 'write_failed' } } as MessageEvent);
        };
        const dead = (): void => {
          gone = true; // later calls are answered at once instead of posting to a dead worker
          answerErr();
        };
        w.addEventListener('error', dead);
        w.addEventListener('messageerror', dead);
        const port: PortLike = {
          get onmessage() {
            return w.onmessage as PortLike['onmessage'];
          },
          set onmessage(h) {
            w.onmessage = h as typeof w.onmessage;
          },
          postMessage: (m, t) => {
            if (gone) queueMicrotask(answerErr);
            else w.postMessage(m, t ?? []);
          },
        };
        try {
          return await OpfsFileSink.open({
            port,
            root: await opfsRoot(),
            size,
            dispose: () => {
              w.terminate();
            },
          });
        } catch (e) {
          w.terminate();
          throw e;
        }
      },
      estimate: () => navigator.storage.estimate(),
      ios: env.ios,
      now: () => new Date(),
    },
  };
}
