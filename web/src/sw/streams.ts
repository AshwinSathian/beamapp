// Service-worker stream core (sinks.md 3), kept free of `self` so it is unit-testable; sw.ts is the thin shell.
//
// One MessageChannel per stream. The page posts `open` to the controlling worker with the channel's second port
// transferred; the worker then talks to the page only on that port. StreamRegistry.handleMessage gets each
// page->worker message and a `reply` bound to that port.
//
// Registry rules:
//   open {id, filename, size?}  register; reply ready. A bad or duplicate id or non-string filename is refused with
//                               {t:'refused', id} (handleMessage returns false). The opener (a Client id from sw.ts) is
//                               recorded; an opened stream nobody fetches within SW_OPEN_TIMEOUT_MS is errored.
//   fetch GET /_stream/<id>     Range header -> 416; unknown id -> 404; id already used -> 410; a fetch whose clientId
//                               is neither the opener's nor empty (navigation) -> 403; else 200 with a ReadableStream
//                               (ByteLengthQueuingStrategy, highWaterMark sink.swHighWaterBytes) and streamHeaders.
//                               Each pull replies {t:'credit', id, bytes: desiredSize}. The browser cancelling the
//                               stream replies {t:'cancelled', id}. 403, 416 do not burn the id.
//   chunk {id, data}            enqueue new Uint8Array(data); a page that ignores credit by more than hwm plus one
//                               chunk errors the stream.
//   end {id}                    the stream is `ending`: it stays live (busy, cancellable) until the browser has read
//                               every queued byte; then the controller closes and {t:'closed', id} is sent. If a size
//                               was declared and the byte count differs, the stream errors and no `closed` is sent.
//   error {id}                  controller.error(...) so the browser marks the download failed; no reply
//   ping                        reply {t:'pong'} (capability probe on the global channel)
//   ping {id}                   stream liveness (sinks.md 3): the stream's port gets {t:'pong', id} while the id is live;
//                               otherwise {t:'refused', id} goes back on the channel it came in on
//   busy                        reply {t:'busy', busy}
//   `busy` is true while any registered stream has not closed, errored or been cancelled. The worker never calls
//   skipWaiting() while busy (sw.ts).
// handleStreamFetch returns null for any URL whose path does not start with /_stream/ (let the network handle it)
// and for non-GET methods it returns 405.
//
// Access control (security.md T-sw): the 128-bit single-use id is the main control. A service worker cannot read
// Sec-Fetch-Site (fetch metadata is added after the SW step), so the opener binding is what we can check:
// subresource fetches must come from the opener's client id; navigations (anchor or iframe download) carry an empty
// clientId, so any navigation that knows the id is accepted. Not guaranteed: that a navigation came from the opener.
import { P } from '../engine/params';
import { sanitizeSegment } from '../engine/names';
import type { Clock } from '../engine/io';

/** Bounded waits on the stream handshake (page open, first credit, browser fetch). Frontend.md 8. */
export const SW_OPEN_TIMEOUT_MS = 10_000;

export type PageToWorker =
  | { t: 'open'; id: string; filename: string; size?: number }
  | { t: 'chunk'; id: string; data: ArrayBuffer }
  | { t: 'end'; id: string }
  | { t: 'error'; id: string }
  | { t: 'ping'; id?: string }
  | { t: 'busy' };

export type WorkerToPage =
  | { t: 'ready'; id: string }
  | { t: 'refused'; id: string }
  | { t: 'credit'; id: string; bytes: number }
  | { t: 'closed'; id: string }
  | { t: 'cancelled'; id: string }
  | { t: 'pong'; id?: string }
  | { t: 'busy'; busy: boolean };

export const STREAM_PREFIX = '/_stream/';

// Lone surrogates make encodeURIComponent throw; replace them first.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
// Stream ids are b64u; anything else is refused so an id can never smuggle a path or header text.
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** RFC 5987/6266: attachment; filename*=UTF-8''<percent-encoded>, encoding everything but attr-chars. */
export function contentDisposition(filename: string): string {
  const enc = encodeURIComponent(filename.replace(LONE_SURROGATE, '\uFFFD')).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
  return `attachment; filename*=UTF-8''${enc}`;
}

/** The fixed header set from sinks.md 3. Content-Length only when size is given. */
export function streamHeaders(filename: string, size?: number): Headers {
  const h = new Headers({
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': contentDisposition(filename),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'Cache-Control': 'no-store',
  });
  if (size !== undefined) h.set('Content-Length', String(size));
  return h;
}

interface Entry {
  size?: number | undefined;
  fetched: boolean;
  ending: boolean; // `end` received; closes once the queue has drained
  finished: boolean; // closed, errored or cancelled; the heavy fields below are dropped
  received: number;
  granted: number; // bytes of credit sent so far (absolute credit is only re-sent once the page has spent it)
  refuse?: (() => void) | undefined; // tells the page a worker-side failure happened
  pong?: (() => void) | undefined; // answers a liveness ping on the stream's own port
  openerId?: string | undefined;
  timer?: unknown;
  closeReply?: (() => void) | undefined;
  filename?: string | undefined;
  stream?: ReadableStream<Uint8Array> | undefined;
  controller?: ReadableStreamDefaultController<Uint8Array> | undefined;
}

const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
  clearTimeout: (h) => {
    globalThis.clearTimeout(h as ReturnType<typeof setTimeout>);
  },
};

export class StreamRegistry {
  // Finished entries stay as small 'used' markers so a replayed id gets 410; the worker is short-lived.
  private readonly entries = new Map<string, Entry>();
  private readonly hwm: number;
  private readonly clock: Clock;

  /** highWaterMark defaults to P.sink.swHighWaterBytes. */
  constructor(o: { highWaterMark?: number; clock?: Clock } = {}) {
    this.hwm = o.highWaterMark ?? P.sink.swHighWaterBytes;
    this.clock = o.clock ?? realClock;
  }

  /** Returns false only for a refused `open` (a refused reply was sent). openerId is the opening Client's id. */
  handleMessage(raw: PageToWorker, reply: (m: WorkerToPage) => void, openerId?: string): boolean {
    // Untrusted input: validate shape before use. Never log anything from it.
    const msg = raw as PageToWorker | null;
    if (typeof msg !== 'object' || msg === null) return true;
    switch (msg.t) {
      case 'ping': {
        if (!('id' in msg)) {
          reply({ t: 'pong' });
          return true;
        }
        const e = this.live(msg.id);
        if (e?.pong) e.pong();
        else if (typeof msg.id === 'string' && ID_RE.test(msg.id)) reply({ t: 'refused', id: msg.id });
        return true;
      }
      case 'busy':
        reply({ t: 'busy', busy: this.busy });
        return true;
      case 'open': {
        const { id, filename, size } = msg;
        if (
          typeof id !== 'string' ||
          !ID_RE.test(id) ||
          this.entries.has(id) ||
          typeof filename !== 'string'
        ) {
          reply({ t: 'refused', id: typeof id === 'string' ? id : '' });
          return false;
        }
        const e = this.create(id, filename, size, reply);
        e.openerId = openerId;
        e.timer = this.clock.setTimeout(() => {
          // Opened but never fetched (download blocked): fail it so busy clears.
          if (!e.fetched) this.fail(e);
        }, SW_OPEN_TIMEOUT_MS);
        this.entries.set(id, e);
        reply({ t: 'ready', id });
        return true;
      }
      case 'chunk': {
        const e = this.live(msg.id);
        if (!e?.controller || e.ending || !(msg.data instanceof ArrayBuffer) || msg.data.byteLength === 0)
          return true;
        if (e.received + msg.data.byteLength > e.granted + P.frame.chunkPlaintext) {
          this.fail(e); // the page ignores credit
          return true;
        }
        e.received += msg.data.byteLength;
        e.controller.enqueue(new Uint8Array(msg.data));
        return true;
      }
      case 'end': {
        const e = this.live(msg.id);
        if (!e || e.ending) return true;
        if (e.size !== undefined && e.received !== e.size) {
          this.fail(e); // never report success for a short or long file
          return true;
        }
        e.ending = true;
        e.closeReply = () => {
          reply({ t: 'closed', id: msg.id });
        };
        this.maybeClose(e);
        return true;
      }
      case 'error': {
        const e = this.live(msg.id);
        if (e) this.fail(e, false);
        return true;
      }
    }
    return true;
  }

  private live(id: unknown): Entry | undefined {
    const e = typeof id === 'string' ? this.entries.get(id) : undefined;
    return e && !e.finished ? e : undefined;
  }

  private settle(e: Entry): void {
    e.finished = true;
    this.clock.clearTimeout(e.timer);
    e.stream = e.controller = e.filename = e.closeReply = e.refuse = e.pong = undefined;
  }

  /** notify: tell the page (worker-initiated failures); false for the page's own `error`. */
  private fail(e: Entry, notify = true): void {
    const c = e.controller;
    const refuse = e.refuse;
    this.settle(e);
    c?.error(new Error('aborted'));
    if (notify) refuse?.();
  }

  /** Closes an ending stream once every queued byte has been read by the browser. */
  private maybeClose(e: Entry): void {
    const c = e.controller;
    // Not before the browser fetched: a zero-byte file must still be served, not 410.
    if (!e.ending || !e.fetched || e.finished || !c || c.desiredSize !== this.hwm) return;
    const done = e.closeReply;
    this.settle(e);
    c.close();
    done?.();
  }

  private create(id: string, rawName: string, rawSize: unknown, reply: (m: WorkerToPage) => void): Entry {
    const size =
      typeof rawSize === 'number' && Number.isSafeInteger(rawSize) && rawSize >= 0 ? rawSize : undefined;
    const e: Entry = {
      filename: sanitizeSegment(rawName.replace(/[/\\]/g, '_')),
      size,
      fetched: false,
      ending: false,
      finished: false,
      received: 0,
      granted: 0,
      refuse: () => {
        reply({ t: 'refused', id });
      },
      pong: () => {
        reply({ t: 'pong', id });
      },
    };
    e.stream = new ReadableStream<Uint8Array>(
      {
        start: (c) => {
          e.controller = c;
        },
        // Absolute credit: the page may send desiredSize more bytes (sinks.md 3).
        pull: (c) => {
          if (e.finished) return;
          if (e.ending) this.maybeClose(e);
          else if (c.desiredSize !== null && e.received >= e.granted) {
            // The page overwrites its credit with each message, so grant again only once it has spent the last grant.
            e.granted = e.received + c.desiredSize;
            reply({ t: 'credit', id, bytes: c.desiredSize });
          }
        },
        cancel: () => {
          if (e.finished) return;
          this.settle(e);
          reply({ t: 'cancelled', id });
        },
      },
      new ByteLengthQueuingStrategy({ highWaterMark: this.hwm }),
    );
    return e;
  }

  get busy(): boolean {
    for (const e of this.entries.values()) if (!e.finished) return true;
    return false;
  }

  /** Marks the id fetched and returns its entry, or the status to answer with. */
  claim(request: Request, id: string, clientId = ''): Entry | number {
    const e = this.entries.get(id);
    if (!e) return 404;
    if (request.headers.has('Range')) return 416;
    if (e.openerId !== undefined && clientId !== '' && clientId !== e.openerId) return 403;
    if (e.fetched || e.finished) return 410;
    e.fetched = true;
    this.clock.clearTimeout(e.timer);
    return e;
  }
}

const status = (code: number): Response =>
  new Response(null, { status: code, headers: { 'Cache-Control': 'no-store' } });

/** clientId is FetchEvent.clientId: empty for navigations (sw.ts passes it through). */
export function handleStreamFetch(reg: StreamRegistry, request: Request, clientId = ''): Response | null {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(STREAM_PREFIX)) return null;
  if (request.method !== 'GET') return status(405);
  const r = reg.claim(request, url.pathname.slice(STREAM_PREFIX.length), clientId);
  if (typeof r === 'number') return status(r);
  return new Response(r.stream, { status: 200, headers: streamHeaders(r.filename ?? '', r.size) });
}
