/// <reference lib="webworker" />
// Service worker shell (sinks.md 3). All logic lives in streams.ts; this file only wires events.
//   install:  skipWaiting() only when no previous worker controls a client with a busy stream (first install).
//   activate: clients.claim() on first install.
//   message:  {t:'open'} arrives with ports[0]; that port carries every later message for the stream.
//             {t:'busy'} and {t:'ping'} may arrive on the global message channel from a newer page.
//   fetch:    handleStreamFetch(registry, request) ?? network.
import { StreamRegistry, handleStreamFetch, type PageToWorker, type WorkerToPage } from './streams';

declare const self: ServiceWorkerGlobalScope;

const registry = new StreamRegistry();
let firstInstall = false;

self.addEventListener('install', (e) => {
  // An existing active worker may be mid-stream: the new one waits for its clients to go (sinks.md 3).
  firstInstall = !self.registration.active;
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
    port.onmessage = (pe) => {
      registry.handleMessage(pe.data as PageToWorker, reply);
    };
    registry.handleMessage(msg, reply);
  } else if (msg?.t === 'busy' || msg?.t === 'ping') {
    registry.handleMessage(msg, (m) => {
      src.postMessage(m);
    });
  }
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  const res = handleStreamFetch(registry, e.request);
  if (res) e.respondWith(res);
});
