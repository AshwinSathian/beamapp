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

/** RFC 5987/6266: attachment; filename*=UTF-8''<percent-encoded>, encoding everything but attr-chars. */
export function contentDisposition(filename: string): string {
  throw new Error('not implemented: SINK-SW');
}

/** The fixed header set from sinks.md 3. Content-Length only when size is given. */
export function streamHeaders(filename: string, size?: number): Headers {
  throw new Error('not implemented: SINK-SW');
}

export class StreamRegistry {
  /** highWaterMark defaults to P.sink.swHighWaterBytes. */
  constructor(o: { highWaterMark?: number } = {}) {
    throw new Error('not implemented: SINK-SW');
  }
  handleMessage(msg: PageToWorker, reply: (m: WorkerToPage) => void): void {
    throw new Error('not implemented: SINK-SW');
  }
  get busy(): boolean {
    throw new Error('not implemented: SINK-SW');
  }
}

export function handleStreamFetch(reg: StreamRegistry, request: Request): Response | null {
  throw new Error('not implemented: SINK-SW');
}
