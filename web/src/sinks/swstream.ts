// Page side of the service-worker stream (sinks.md 3). One MessageChannel per stream.
//
//   open(): sendOpen({t:'open', id, filename, size}) (the caller transfers the worker's port with it), wait for
//           {t:'ready', id}, then startDownload('/_stream/' + id). Resolves once ready.
//   write(offset, data): offsets must be contiguous from 0 (else SinkError('bad_offset')). Waits until credit > 0,
//           posts {t:'chunk', id, data: <ArrayBuffer>} transferring the buffer, credit -= data.byteLength.
//           Zero copy only when `data` spans its whole buffer (byteOffset 0 and byteLength == buffer.byteLength):
//           that buffer is transferred and the caller must not touch `data` again. A view into a larger buffer is
//           copied first (data.slice()) and the copy is transferred, so the caller's buffer is never detached.
//           Credit comes only from {t:'credit', id, bytes} (absolute desiredSize: credit = bytes).
//   close(): posts {t:'end', id}; resolves on {t:'closed', id}.
//   abort(): posts {t:'error', id}; resolves at once.
//   {t:'cancelled', id} (the user cancelled the browser download): every pending and later write rejects with
//           SinkError('cancelled').
//   While open, posts {t:'ping', id} every sink.swKeepAliveMs (Firefox and Safari stop idle workers); stops after
//   close, abort or cancel. The worker answers {t:'pong', id} on this port while it holds the stream. A worker that
//   died took the stream with it and cannot answer, which is otherwise indistinguishable from a paused download:
//   when SW_MISSED_PONGS pings in a row go unanswered, or the worker answers {t:'refused', id}, the sink fails and
//   writes reject with SinkError('write_failed').
//   newStreamId(): b64u of 16 random bytes.
import type { Clock, FileSink } from '../engine/io';
import { STREAM_PREFIX, SW_OPEN_TIMEOUT_MS, type PageToWorker, type WorkerToPage } from '../sw/streams';
import { b64uEncode, randomBytes } from '../engine/bytes';
import { SinkError } from '../engine/errors';
import { P } from '../engine/params';

export interface PortLike {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

/** Unanswered liveness pings in a row before the stream counts as lost (sinks.md 3). */
export const SW_MISSED_PONGS = 2;

const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (cb, ms) => {
    return globalThis.setTimeout(cb, ms);
  },
  clearTimeout: (h) => {
    globalThis.clearTimeout(h as ReturnType<typeof setTimeout>);
  },
};

export function newStreamId(): string {
  return b64uEncode(randomBytes(16));
}

type State = 'open' | 'closing' | 'closed' | 'aborted' | 'cancelled';

export class SwStreamSink implements FileSink {
  private credit = 0;
  private offset = 0;
  private state: State = 'open';
  private ping: unknown;
  private unanswered = 0;
  private gotCredit = false;
  private creditTimer: unknown;
  private sendPing: () => void;
  private waiters: Array<() => void> = [];
  private onClosed: { resolve: () => void; reject: (e: unknown) => void } | null = null;

  private constructor(
    private readonly port: PortLike,
    private readonly id: string,
    private readonly clock: Clock,
    sendPing?: () => void,
  ) {
    this.sendPing =
      sendPing ??
      (() => {
        port.postMessage({ t: 'ping', id } satisfies PageToWorker);
      });
  }

  static async open(o: {
    port: PortLike;
    id: string;
    filename: string;
    size?: number;
    sendOpen: (msg: Extract<PageToWorker, { t: 'open' }>) => void;
    startDownload: (url: string) => void;
    sendPing?: () => void;
    clock?: Clock;
  }): Promise<SwStreamSink> {
    const sink = new SwStreamSink(o.port, o.id, o.clock ?? realClock, o.sendPing);
    const clock = o.clock ?? realClock;
    let timer: unknown;
    let opened = false;
    const ready = new Promise<void>((resolve, reject) => {
      o.port.onmessage = (ev) => {
        // The port is ours alone, but treat the payload as untrusted anyway.
        const m = ev.data as Partial<WorkerToPage> | null;
        if (typeof m !== 'object' || m === null || !('id' in m) || m.id !== o.id) return;
        if (m.t === 'ready') resolve();
        else if (m.t === 'refused' && !opened) reject(new SinkError('write_failed'));
        else sink.onWorker(m as WorkerToPage);
        if (m.t === 'cancelled') reject(new SinkError('cancelled'));
      };
    });
    try {
      o.sendOpen(
        o.size === undefined
          ? { t: 'open', id: o.id, filename: o.filename }
          : { t: 'open', id: o.id, filename: o.filename, size: o.size },
      );
      const timeout = new Promise<never>((_, reject) => {
        timer = clock.setTimeout(() => {
          reject(new SinkError('write_failed'));
        }, SW_OPEN_TIMEOUT_MS);
      });
      await Promise.race([ready, timeout]);
      opened = true;
    } catch (e) {
      o.port.onmessage = null;
      o.port.postMessage({ t: 'error', id: o.id } satisfies PageToWorker); // free a half-open entry
      throw e;
    } finally {
      clock.clearTimeout(timer);
    }
    sink.schedulePing();
    try {
      o.startDownload(STREAM_PREFIX + o.id);
    } catch (e) {
      sink.stop(); // do not leak the ping timer
      throw e;
    }
    return sink;
  }

  private onWorker(m: WorkerToPage): void {
    if (m.t === 'credit') {
      this.credit = m.bytes;
      this.gotCredit = true;
      this.clock.clearTimeout(this.creditTimer);
      this.wake();
    } else if (m.t === 'pong') {
      this.unanswered = 0;
    } else if (m.t === 'refused') {
      this.finish('aborted'); // worker-side failure after ready
    } else if (m.t === 'cancelled') {
      this.finish('cancelled');
    } else if (m.t === 'closed' && this.state === 'closing') {
      this.state = 'closed';
      this.stop();
      this.onClosed?.resolve();
    }
  }

  private schedulePing(): void {
    this.ping = this.clock.setTimeout(() => {
      if (this.unanswered >= SW_MISSED_PONGS) {
        this.port.postMessage({ t: 'error', id: this.id } satisfies PageToWorker);
        this.finish('aborted');
        return;
      }
      this.unanswered++;
      this.sendPing();
      this.schedulePing();
    }, P.sink.swKeepAliveMs);
  }

  private stop(): void {
    this.clock.clearTimeout(this.ping);
    this.clock.clearTimeout(this.creditTimer);
    this.port.onmessage = null;
  }

  private wake(): void {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  /** Terminal failure: stops pings, releases blocked writers (they re-check state) and a pending close. */
  private finish(s: 'aborted' | 'cancelled'): void {
    this.state = s;
    this.stop();
    this.wake();
    this.onClosed?.reject(new SinkError(s === 'cancelled' ? 'cancelled' : 'write_failed'));
  }

  private isDead(): boolean {
    return this.state !== 'open';
  }

  private fail(): SinkError {
    return new SinkError(this.state === 'cancelled' ? 'cancelled' : 'write_failed');
  }

  async write(offset: number, data: Uint8Array): Promise<void> {
    if (this.state !== 'open') throw this.fail();
    if (offset !== this.offset) throw new SinkError('bad_offset');
    this.offset += data.byteLength;
    if (data.byteLength === 0) return;
    // Take the buffer before waiting so a caller reusing `data` afterwards cannot change what we send.
    const whole =
      data.byteOffset === 0 &&
      data.byteLength === data.buffer.byteLength &&
      data.buffer instanceof ArrayBuffer;
    const buf = whole ? data.buffer : data.slice().buffer;
    while (this.credit <= 0) {
      if (!this.gotCredit && this.creditTimer === undefined) {
        // The browser never fetched the download (blocked), so credit never comes.
        this.creditTimer = this.clock.setTimeout(() => {
          if (this.gotCredit || this.state !== 'open') return;
          this.port.postMessage({ t: 'error', id: this.id } satisfies PageToWorker);
          this.finish('aborted');
        }, SW_OPEN_TIMEOUT_MS);
      }
      await new Promise<void>((r) => this.waiters.push(r));
      if (this.isDead()) throw this.fail();
    }
    this.credit -= buf.byteLength;
    this.port.postMessage({ t: 'chunk', id: this.id, data: buf } satisfies PageToWorker, [buf]);
  }

  close(): Promise<void> {
    if (this.state !== 'open') return Promise.reject(this.fail());
    this.state = 'closing';
    const done = new Promise<void>((resolve, reject) => (this.onClosed = { resolve, reject }));
    this.port.postMessage({ t: 'end', id: this.id } satisfies PageToWorker);
    return done;
  }

  abort(): Promise<void> {
    if (this.state === 'closed' || this.state === 'aborted' || this.state === 'cancelled')
      return Promise.resolve();
    this.port.postMessage({ t: 'error', id: this.id } satisfies PageToWorker);
    this.finish('aborted');
    return Promise.resolve();
  }
}
