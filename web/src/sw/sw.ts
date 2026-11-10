/// <reference lib="webworker" />
// Service worker shell (sinks.md 3). All logic lives in streams.ts; this file only wires events.
//   install:  skipWaiting() only when no previous worker is active (first install). A newer worker otherwise waits
//             for its clients to go, so a stream is never cut mid-download.
//   activate: clients.claim() only on first install (sinks.md 3), so an update never takes over a page mid-session.
//             The flag is read at script evaluation, when registration.active is still null on a first install, so it
//             is also right if the worker restarts between install and activate.
//   message:  {t:'open'} arrives with ports[0]; once accepted that port carries every later message for that one
//             stream id. {t:'busy'} and {t:'ping'} may arrive on the global message channel; a global ping is what
//             keeps the worker alive (only events on the global scope extend its lifetime).
//   fetch:    handleStreamFetch(registry, request, clientId) ?? network.
import { StreamRegistry, handleStreamFetch, type PageToWorker, type WorkerToPage } from './streams';

declare const self: ServiceWorkerGlobalScope;

const registry = new StreamRegistry();
const firstInstall = !self.registration.active;

self.addEventListener('install', (e) => {
  if (firstInstall) e.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (e) => {
  if (firstInstall) e.waitUntil(self.clients.claim());
});

self.addEventListener('message', (e) => {
  // Only our own same-origin window clients may talk to the worker.
  const src = e.source;
  if (!(src instanceof Client) || new URL(src.url).origin !== self.location.origin) return;
  const msg = e.data as PageToWorker | null;
  if (msg?.t === 'open') {
    const port = e.ports[0];
    if (!port) return;
    const reply = (m: WorkerToPage): void => {
      port.postMessage(m);
    };
    if (!registry.handleMessage(msg, reply, src.id)) return; // refused: no handler on the port
    port.onmessage = (pe) => {
      const m = pe.data as PageToWorker | null;
      // One stream per port: ignore `open` and any other id.
      if (typeof m !== 'object' || m === null || m.t === 'open') return;
      if ('id' in m && m.id !== msg.id) return;
      registry.handleMessage(m, reply);
    };
  } else if (msg?.t === 'busy' || msg?.t === 'ping') {
    registry.handleMessage(msg, (m) => {
      src.postMessage(m);
    });
  }
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  const res = handleStreamFetch(registry, e.request, e.clientId);
  if (res) e.respondWith(res);
});
