// Streamed zip sink (sinks.md 3, sw-zip) using client-zip's downloadZip. Store only (client-zip never
// compresses), Zip64 automatically above 4 GiB.
//
//   ZipSink.create({ out, now }) builds the archive lazily: downloadZip(entries()).body is piped into `out`
//     (a FileSink, normally an SwStreamSink named zipFilename(now)) with contiguous offsets.
//   openEntry(segments, mtime): returns a FileSink for one file; its bytes become the entry
//     segments.join('/') with lastModified = new Date(mtime ?? now). Entries are produced strictly one at a time
//     in openEntry order (the engine opens files sequentially).
//   addDir(segments): an entry named segments.join('/') + '/' (keeps empty folders).
//   finish(): ends the entry list and resolves when `out` is closed. abort(): aborts `out`.
//   Per-file failure (engine.md 4, fileFailed): an entry's abort() BEFORE any byte was written to it drops the
//   entry (no member, no directory record) and the archive continues with the next entry; it resolves.
//   abort() AFTER bytes were written cannot drop a half-written member: it aborts the whole archive (`out.abort()`)
//   and REJECTS with SinkError('write_failed'), which ends the transfer; later calls on the ZipSink and its
//   entries reject with SinkError('write_failed') too. A FileSink returned by openEntry rejects writes after its
//   own abort.
//
//   zipFilename(d): `BeamApp yyyy-mm-dd hh.mm.zip` in local time, zero-padded.
//   needsZip64Warning(totalBytes): totalBytes > sink.zip64WarnBytes.
import type { FileSink } from '../engine/io';
import { SinkError } from '../engine/errors';
import { P } from '../engine/params';

const two = (n: number): string => String(n).padStart(2, '0');

export function zipFilename(d: Date): string {
  return `BeamApp ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.zip`;
}

export function needsZip64Warning(totalBytes: number): boolean {
  return totalBytes > P.sink.zip64WarnBytes;
}

interface Item {
  name: string;
  lastModified: Date;
  /** Files only: resolves true on the first byte or close (emit the member), false when dropped. */
  decided?: Promise<boolean>;
  decide?: (emit: boolean) => void;
  stream?: ReadableStream<Uint8Array>;
}

/**
 * Loads client-zip, trying a few times: Firefox has been seen to fail the first dynamic import of the chunk
 * ("Loading failed for the module") right after a large download, which would otherwise end the save (Q66).
 */
export async function loadClientZip(): Promise<typeof import('client-zip')> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await import('client-zip');
    } catch (e) {
      if (attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 250 * attempt));
    }
  }
}

const writeFailed = (): SinkError => new SinkError('write_failed');

export class ZipSink {
  private readonly queue: Item[] = [];
  private wake: (() => void) | null = null;
  private ended = false;
  private err: Error | null = null;
  private open: { done: boolean } | null = null;
  private waiters: Array<{ res: () => void; rej: (e: Error) => void }> = [];
  private errorStreams: Array<(e: Error) => void> = [];
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private readonly done: Promise<void>;

  private constructor(
    private readonly out: FileSink,
    private readonly now: Date,
  ) {
    this.done = this.pump();
  }

  static create(o: { out: FileSink; now: Date }): ZipSink {
    return new ZipSink(o.out, o.now);
  }

  openEntry(segments: string[], mtime?: number): FileSink {
    this.guard();
    // engine.md 4: files arrive one at a time; two open entries would interleave bytes in the stream.
    if (this.open && !this.open.done) {
      void this.fail(writeFailed());
      throw writeFailed();
    }
    const state = { done: false };
    this.open = state;
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    let decide!: (emit: boolean) => void;
    const decided = new Promise<boolean>((r) => (decide = r));
    let decidedYet = false;
    const settle = (emit: boolean): void => {
      if (decidedYet) return;
      decidedYet = true;
      decide(emit);
    };
    const stream = new ReadableStream<Uint8Array>(
      {
        start: (c) => {
          ctrl = c;
          this.errorStreams.push((e) => {
            settle(false);
            try {
              c.error(e);
            } catch {
              /* already closed */
            }
          });
        },
        // highWaterMark 0: pull fires only when the zip writer wants more, which is our write() backpressure.
        pull: () => {
          const w = this.waiters;
          this.waiters = [];
          for (const x of w) x.res();
        },
      },
      { highWaterMark: 0 },
    );
    // protocol.md 5 allows any safe-integer mtime; past the Date range it would abort the archive (audit E7).
    const t = new Date(mtime ?? this.now);
    const lastModified = Number.isNaN(t.getTime()) ? new Date(this.now) : t;
    this.push({ name: segments.join('/'), lastModified, decided, stream });

    let offset = 0;
    return {
      write: async (off: number, data: Uint8Array): Promise<void> => {
        this.guard();
        if (state.done) throw writeFailed();
        if (off !== offset) throw new SinkError('bad_offset');
        if (data.byteLength === 0) return;
        settle(true);
        offset += data.byteLength;
        // Copy: the caller may reuse its buffer while the zip writer still holds the chunk (Q51).
        ctrl.enqueue(data.slice());
        await new Promise<void>((res, rej) => this.waiters.push({ res, rej }));
        this.guard();
      },
      close: (): Promise<void> => {
        this.guard();
        if (state.done) throw writeFailed();
        state.done = true;
        settle(true);
        ctrl.close();
        return Promise.resolve();
      },
      abort: async (): Promise<void> => {
        if (state.done) return;
        state.done = true;
        if (offset > 0) {
          // A half-written member cannot be dropped from a streamed zip (sinks.md 3).
          await this.fail(writeFailed());
          throw writeFailed();
        }
        settle(false);
        ctrl.close();
      },
    };
  }

  addDir(segments: string[]): void {
    this.guard();
    this.push({ name: segments.join('/') + '/', lastModified: this.now });
  }

  async finish(): Promise<void> {
    if (!this.err) {
      if (this.open && !this.open.done) await this.fail(writeFailed());
      this.ended = true;
      this.wake?.();
    }
    await this.done;
    if (this.err) throw this.err;
  }

  async abort(): Promise<void> {
    await this.fail(writeFailed());
  }

  private guard(): void {
    if (this.err) throw this.err;
  }

  private push(it: Item): void {
    this.queue.push(it);
    this.wake?.();
  }

  private async fail(e: Error): Promise<void> {
    if (this.err) return;
    this.err = e;
    const w = this.waiters;
    this.waiters = [];
    for (const x of w) x.rej(e);
    for (const f of this.errorStreams) f(e);
    this.wake?.();
    void this.reader?.cancel().catch(() => undefined);
    await this.out.abort();
  }

  private async *entries(): AsyncGenerator<{
    name: string;
    lastModified: Date;
    input?: ReadableStream<Uint8Array>;
  }> {
    let i = 0;
    for (;;) {
      while (i < this.queue.length) {
        const it = this.queue[i++] as Item;
        if (!it.decided) yield { name: it.name, lastModified: it.lastModified };
        else if (await it.decided)
          yield {
            name: it.name,
            lastModified: it.lastModified,
            input: it.stream as ReadableStream<Uint8Array>,
          };
        if (this.err) return;
      }
      if (this.err || this.ended) return;
      await new Promise<void>((r) => (this.wake = r));
    }
  }

  private async pump(): Promise<void> {
    try {
      // Dynamic import keeps client-zip out of the main chunk (plan SINK-ZIP).
      const { downloadZip } = await loadClientZip();
      const body = downloadZip(this.entries(), { buffersAreUTF8: true }).body;
      if (!body) throw writeFailed();
      this.reader = body.getReader();
      let off = 0;
      for (;;) {
        const { done, value } = await this.reader.read();
        if (done) break;
        // A sink may transfer the buffer it is given (SwStreamSink does, Q51(10)), which empties the view. client-zip
        // still reads its own chunk after yielding it (it sums the central directory's size that way), so the sink
        // gets a copy: handing over the chunk itself wrote a zip whose central directory size was 0 (Q66).
        const chunk = value.slice();
        await this.out.write(off, chunk);
        off += value.byteLength;
      }
      if (!this.err) await this.out.close();
    } catch (e) {
      if (!this.err) await this.fail(e instanceof SinkError ? e : writeFailed());
    }
  }
}
