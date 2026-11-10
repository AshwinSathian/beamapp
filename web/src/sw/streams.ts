// Service-worker stream core (sinks.md 3), kept free of `self` so it is unit-testable; sw.ts is the thin shell.
//
// One MessageChannel per stream. The page posts `open` to the controlling worker with the channel's second port
// transferred; the worker then talks to the page only on that port. StreamRegistry.handleMessage gets each
// page->worker message and a `reply` bound to that port.
//
// Registry rules:
//   open {id, filename, size?}  register; reply ready. A second open for a known id is ignored.
//   fetch GET /_stream/<id>     Range header -> 416; unknown id -> 404; id already fetched -> 410; else 200 with a
//                               ReadableStream (ByteLengthQueuingStrategy, highWaterMark sink.swHighWaterBytes) and
//                               streamHeaders(filename, size). Each pull replies {t:'credit', id, bytes: desiredSize}.
//                               The browser cancelling the stream replies {t:'cancelled', id}.
//   chunk {id, data}            enqueue new Uint8Array(data)
//   end {id}                    close the stream, reply {t:'closed', id}
//   error {id}                  controller.error(...) so the browser marks the download failed; no reply
//   ping                        reply {t:'pong'}
//   busy                        reply {t:'busy', busy}
//   `busy` is true while any registered stream has not ended, errored or been cancelled. The worker never calls
//   skipWaiting() while busy (sw.ts).
// handleStreamFetch returns null for any URL whose path does not start with /_stream/ (let the network handle it)
// and for non-GET methods it returns 405.
import { P } from '../engine/params';
import { sanitizeSegment } from '../engine/names';

export type PageToWorker =
  | { t: 'open'; id: string; filename: string; size?: number }
  | { t: 'chunk'; id: string; data: ArrayBuffer }
  | { t: 'end'; id: string }
  | { t: 'error'; id: string }
  | { t: 'ping' }
  | { t: 'busy' };

export type WorkerToPage =
  | { t: 'ready'; id: string }
  | { t: 'credit'; id: string; bytes: number }
  | { t: 'closed'; id: string }
  | { t: 'cancelled'; id: string }
  | { t: 'pong' }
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
  filename: string;
  size?: number;
  fetched: boolean;
  finished: boolean; // ended, errored or cancelled
  stream: ReadableStream<Uint8Array>;
  controller: ReadableStreamDefaultController<Uint8Array>;
}

export class StreamRegistry {
  // ponytail: entries stay as tombstones so a replayed id gets 410; the worker is short-lived, add pruning if not.
  private readonly entries = new Map<string, Entry>();
  private readonly hwm: number;

  /** highWaterMark defaults to P.sink.swHighWaterBytes. */
  constructor(o: { highWaterMark?: number } = {}) {
    this.hwm = o.highWaterMark ?? P.sink.swHighWaterBytes;
  }

  handleMessage(raw: PageToWorker, reply: (m: WorkerToPage) => void): void {
    // Untrusted input: validate shape before use. Never log anything from it.
    const msg = raw as PageToWorker | null;
    if (typeof msg !== 'object' || msg === null) return;
    switch (msg.t) {
      case 'ping':
        reply({ t: 'pong' });
        return;
      case 'busy':
        reply({ t: 'busy', busy: this.busy });
        return;
      case 'open': {
        const { id, filename, size } = msg;
        if (typeof id !== 'string' || !ID_RE.test(id) || this.entries.has(id)) return;
        if (typeof filename !== 'string') return;
        this.entries.set(id, this.create(id, filename, size, reply));
        reply({ t: 'ready', id });
        return;
      }
      case 'chunk': {
        const e = this.live(msg.id);
        if (!e || !(msg.data instanceof ArrayBuffer)) return;
        e.controller.enqueue(new Uint8Array(msg.data));
        return;
      }
      case 'end': {
        const e = this.live(msg.id);
        if (!e) return;
        e.finished = true;
        e.controller.close();
        reply({ t: 'closed', id: msg.id });
        return;
      }
      case 'error': {
        const e = this.live(msg.id);
        if (!e) return;
        e.finished = true;
        e.controller.error(new Error('aborted'));
        return;
      }
    }
  }

  private live(id: unknown): Entry | undefined {
    const e = typeof id === 'string' ? this.entries.get(id) : undefined;
    return e && !e.finished ? e : undefined;
  }

  private create(id: string, rawName: string, rawSize: unknown, reply: (m: WorkerToPage) => void): Entry {
    const size =
      typeof rawSize === 'number' && Number.isSafeInteger(rawSize) && rawSize >= 0 ? rawSize : undefined;
    const e = {
      filename: sanitizeSegment(rawName.replace(/[/\\]/g, '_')),
      size,
      fetched: false,
      finished: false,
    } as Entry;
    e.stream = new ReadableStream<Uint8Array>(
      {
        start: (c) => {
          e.controller = c;
        },
        // Absolute credit: the page may send desiredSize more bytes (sinks.md 3).
        pull: (c) => {
          if (!e.finished && c.desiredSize !== null) reply({ t: 'credit', id, bytes: c.desiredSize });
        },
        cancel: () => {
          if (e.finished) return;
          e.finished = true;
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
  claim(request: Request, id: string): Entry | number {
    const e = this.entries.get(id);
    if (!e) return 404;
    if (request.headers.has('Range')) return 416;
    if (e.fetched) return 410;
    e.fetched = true;
    return e;
  }
}

const status = (code: number): Response =>
  new Response(null, { status: code, headers: { 'Cache-Control': 'no-store' } });

export function handleStreamFetch(reg: StreamRegistry, request: Request): Response | null {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(STREAM_PREFIX)) return null;
  if (request.method !== 'GET') return status(405);
  // A foreign site must not be able to pull a stream even if it learned an id (security.md T-sw).
  const site = request.headers.get('Sec-Fetch-Site');
  if (site !== null && site !== 'same-origin' && site !== 'none') return status(403);
  const r = reg.claim(request, url.pathname.slice(STREAM_PREFIX.length));
  if (typeof r === 'number') return status(r);
  return new Response(r.stream, { status: 200, headers: streamHeaders(r.filename, r.size) });
}
