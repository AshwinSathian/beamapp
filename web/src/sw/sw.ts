/// <reference lib="webworker" />
// Service worker shell (sinks.md 3). All logic lives in streams.ts; this file only wires events.
//   install:  skipWaiting() only when no previous worker controls a client with a busy stream (first install).
//   activate: clients.claim() on first install.
//   message:  {t:'open'} arrives with ports[0]; that port carries every later message for the stream.
//             {t:'busy'} and {t:'ping'} may arrive on the global message channel from a newer page.
//   fetch:    handleStreamFetch(registry, request) ?? network.
export {};
