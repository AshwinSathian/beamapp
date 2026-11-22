// In-memory test harness for the engine (engine.md section 2). Infrastructure: fully implemented, not a stub.
// Everything is deterministic except WebCrypto's async scheduling; use settle()/waitFor() to let work finish.
import { SinkError } from '../errors';
import { P } from '../params';
import type { Channel, Clock, FileSink, SourceFile } from '../io';

// ---------- channels ----------

export interface FaultPlan {
  /** Close both ends after this many frames have been delivered in the a->b direction. */
  dropAfterFrames?: number;
  /** Stop delivering a->b after this many frames, silently; the channel stays open (truncation). */
  truncateAfterFrames?: number;
  /**
   * a->b frame ordinals (0-based, counted at send) delivered twice. Applies to DATA frames only: a duplicated
   * CTRL frame repeats its seq, which is a replay the receiver must reject (crypto.md 7), not a benign fault.
   */
  duplicate?: number[];
  /**
   * a->b frame ordinal k is held at send time and delivered right after ordinal k+1, however the sender paces
   * its sends (sync or with awaits in between). If no k+1 is ever sent, k is never delivered.
   */
  reorder?: number[];
  /** a->b frame ordinal and byte offset to flip (xor 0x01). */
  corrupt?: { ordinal: number; byte: number }[];
  /** Hold frames instead of delivering on the next microtask; release with pair.flush(). */
  manual?: boolean;
}

interface Pending {
  frame: Uint8Array;
  ordinal: number;
}

class End implements Channel {
  frameCbs: ((f: Uint8Array) => void)[] = [];
  drainCbs: (() => void)[] = [];
  closeCbs: (() => void)[] = [];
  outbox: Pending[] = [];
  peer!: End;
  closed = false;
  sentOrdinal = 0;
  deliveredCount = 0;
  bytesQueued = 0;
  flushScheduled = false;
  /** Frame held back by a reorder fault until the next ordinal is sent. */
  held: Pending | undefined;

  constructor(
    private readonly pair: ChannelPair,
    readonly name: 'a' | 'b',
  ) {}

  get bufferedAmount(): number {
    return this.bytesQueued;
  }

  send(frame: Uint8Array): void {
    if (this.closed) throw new Error(`channel ${this.name} closed`);
    const copy = frame.slice();
    const ordinal = this.sentOrdinal++;
    const plan = this.name === 'a' ? this.pair.plan : {};
    for (const c of plan.corrupt ?? [])
      if (c.ordinal === ordinal && c.byte < copy.length) copy[c.byte]! ^= 0x01;
    this.pair.sentLog.push({ from: this.name, frame: copy });
    const p = { frame: copy, ordinal };
    if (plan.reorder?.includes(ordinal)) {
      this.held = p;
      return;
    }
    this.enqueue(p, plan);
    if (this.held && this.held.ordinal === ordinal - 1) {
      this.enqueue(this.held, plan);
      this.held = undefined;
    }
    if (!plan.manual) this.scheduleFlush();
  }

  private enqueue(p: Pending, plan: FaultPlan): void {
    const isData = p.frame[1] === 1;
    const copies = isData && plan.duplicate?.includes(p.ordinal) ? 2 : 1;
    for (let i = 0; i < copies; i++) {
      this.outbox.push({ frame: i ? p.frame.slice() : p.frame, ordinal: p.ordinal });
      this.bytesQueued += p.frame.length;
    }
  }

  scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      this.flush(Infinity);
    });
  }

  flush(maxBytes: number): void {
    const plan = this.name === 'a' ? this.pair.plan : {};
    let budget = maxBytes;
    while (this.outbox.length && budget > 0 && !this.closed) {
      const p = this.outbox.shift()!;
      budget -= p.frame.length;
      this.bytesQueued -= p.frame.length;
      if (plan.truncateAfterFrames !== undefined && this.deliveredCount >= plan.truncateAfterFrames) continue;
      this.deliveredCount++;
      this.pair.deliveredLog.push({ to: this.peer.name, frame: p.frame });
      for (const cb of this.peer.frameCbs) cb(p.frame);
      if (plan.dropAfterFrames !== undefined && this.deliveredCount >= plan.dropAfterFrames) {
        this.pair.closeBoth();
        return;
      }
    }
    if (this.bytesQueued <= P.transfer.sendResumeBufferedBytes) for (const cb of this.drainCbs) cb();
  }

  onFrame(cb: (f: Uint8Array) => void): void {
    this.frameCbs.push(cb);
  }
  onDrain(cb: () => void): void {
    this.drainCbs.push(cb);
  }
  onClose(cb: () => void): void {
    this.closeCbs.push(cb);
  }
  /** Graceful close, like RTCDataChannel: queued frames are delivered first. Abrupt loss is dropAfterFrames. */
  close(): void {
    if (this.closed) return;
    this.pair.flush();
    this.pair.closeBoth();
  }
}

export class ChannelPair {
  readonly a: End;
  readonly b: End;
  /** Every frame accepted by send(), after corruption. */
  readonly sentLog: { from: 'a' | 'b'; frame: Uint8Array }[] = [];
  /** Every frame handed to a receiver callback, in delivery order. */
  readonly deliveredLog: { to: 'a' | 'b'; frame: Uint8Array }[] = [];

  constructor(readonly plan: FaultPlan = {}) {
    this.a = new End(this, 'a');
    this.b = new End(this, 'b');
    this.a.peer = this.b;
    this.b.peer = this.a;
  }

  /** Manual mode: deliver up to maxBytes from each side. */
  flush(maxBytes = Infinity): void {
    this.a.flush(maxBytes);
    this.b.flush(maxBytes);
  }

  closeBoth(): void {
    for (const e of [this.a, this.b]) {
      if (e.closed) continue;
      e.closed = true;
      e.outbox = [];
      e.held = undefined;
      e.bytesQueued = 0;
      for (const cb of e.closeCbs) queueMicrotask(cb);
    }
  }

  get closed(): boolean {
    return this.a.closed;
  }
}

/** a is conventionally the sender's end, b the receiver's. Faults apply to a->b. */
export function channelPair(plan: FaultPlan = {}): ChannelPair {
  return new ChannelPair(plan);
}

// ---------- clock ----------

export class FakeClock implements Clock {
  private t = 0;
  private seq = 0;
  private timers = new Map<number, { at: number; cb: () => void }>();

  now(): number {
    return this.t;
  }
  setTimeout(cb: () => void, ms: number): unknown {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + Math.max(0, ms), cb });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.timers.delete(h as number);
  }
  /** Runs due timers in time order, including ones scheduled by callbacks within the window. */
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      let next: [number, { at: number; cb: () => void }] | undefined;
      for (const e of this.timers) if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e;
      if (!next) break;
      this.timers.delete(next[0]);
      this.t = next[1].at;
      next[1].cb();
    }
    this.t = end;
  }
  get pending(): number {
    return this.timers.size;
  }
}

// ---------- source files ----------

export interface MemorySourceOptions {
  fileId?: Uint8Array;
  lastModified?: number;
  /** read() rejects (NotReadableError) for any read touching this offset. */
  failReadAt?: number;
  /** After this many successful reads, the file "changes": lastModified bumps and content flips. */
  mutateAfterReads?: number;
}

export class MemorySourceFile implements SourceFile {
  readonly fileId: Uint8Array;
  readonly size: number;
  readonly lastModified: number;
  reads = 0;
  readLog: { offset: number; length: number }[] = [];
  private currentModified: number;
  private content: Uint8Array;

  constructor(
    readonly fileIdx: number,
    bytes: Uint8Array,
    private readonly o: MemorySourceOptions = {},
  ) {
    this.content = bytes.slice();
    this.size = bytes.length;
    this.lastModified = o.lastModified ?? 1_700_000_000_000 + fileIdx;
    this.currentModified = this.lastModified;
    this.fileId = o.fileId ?? crypto.getRandomValues(new Uint8Array(16));
  }

  async stat(): Promise<{ size: number; lastModified: number }> {
    return { size: this.content.length, lastModified: this.currentModified };
  }

  async read(offset: number, length: number): Promise<Uint8Array> {
    const f = this.o.failReadAt;
    if (f !== undefined && offset <= f && f < offset + Math.max(1, length)) {
      throw new DOMException('The requested file could not be read', 'NotReadableError');
    }
    if (offset < 0 || offset + length > this.content.length)
      throw new RangeError(`read ${offset}+${length} out of range`);
    this.reads++;
    this.readLog.push({ offset, length });
    const out = this.content.slice(offset, offset + length);
    if (this.o.mutateAfterReads !== undefined && this.reads === this.o.mutateAfterReads) {
      this.currentModified += 1;
      this.content = this.content.map((b) => b ^ 0xff);
    }
    return out;
  }

  /** The bytes as they were when the file was picked. */
  original(): Uint8Array {
    return this.o.mutateAfterReads !== undefined && this.reads >= this.o.mutateAfterReads
      ? this.content.map((b) => b ^ 0xff)
      : this.content.slice();
  }
}

// ---------- sinks ----------

export interface MemorySinkOptions {
  /** Each write awaits this before resolving (slow disk). */
  delay?: () => Promise<void>;
  /** The nth write (0-based) rejects (disk full). */
  failAtWrite?: number;
  /**
   * abort() rejects with SinkError('write_failed') once any byte was written, like a zip entry that was already
   * piped into the archive (engine.md 4, sinks.md 7).
   */
  abortFailsAfterWrite?: boolean;
}

export class MemoryFileSink implements FileSink {
  writes: { offset: number; length: number }[] = [];
  closed = false;
  aborted = false;
  private chunks: Uint8Array[] = [];
  private nextOffset = 0;
  /** Violations of the FileSink contract (non-contiguous offsets, writes after close). Tests assert it stays empty. */
  violations: string[] = [];

  constructor(private readonly o: MemorySinkOptions = {}) {}

  async write(offset: number, data: Uint8Array): Promise<void> {
    if (this.closed || this.aborted) this.violations.push(`write after ${this.closed ? 'close' : 'abort'}`);
    if (offset !== this.nextOffset) this.violations.push(`offset ${offset}, expected ${this.nextOffset}`);
    const n = this.writes.length;
    this.writes.push({ offset, length: data.length });
    if (this.o.delay) await this.o.delay();
    if (this.o.failAtWrite === n) throw new DOMException('Quota exceeded', 'QuotaExceededError');
    this.chunks.push(data.slice());
    this.nextOffset = offset + data.length;
  }
  async close(): Promise<void> {
    if (this.closed) this.violations.push('double close');
    this.closed = true;
  }
  async abort(): Promise<void> {
    if (this.o.abortFailsAfterWrite && this.writes.length > 0)
      throw new SinkError('write_failed', 'cannot drop an entry that was already written');
    this.aborted = true;
    this.chunks = [];
  }
  bytes(): Uint8Array {
    const out = new Uint8Array(this.chunks.reduce((a, c) => a + c.length, 0));
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  }
}

// ---------- nonce spy ----------

/**
 * Wraps crypto.subtle.importKey/encrypt to detect any AES-GCM (key, nonce) pair used twice.
 * Keys imported with importKey('raw', ...) are identified by their bytes, so re-importing the same key
 * material is still caught; this is why the engine must import AES keys raw from KeySchedule bytes
 * (engine.md 1, crypto.md 10). Keys created any other way are tracked per CryptoKey object only.
 */
export function installNonceSpy(): {
  readonly uses: number;
  readonly violations: string[];
  uninstall(): void;
} {
  const subtle = crypto.subtle;
  const origImport = subtle.importKey.bind(subtle);
  const origEncrypt = subtle.encrypt.bind(subtle);
  const raw = new WeakMap<CryptoKey, string>();
  let objects = 0;
  const idOf = (k: CryptoKey) => {
    let id = raw.get(k);
    if (id === undefined) raw.set(k, (id = `object#${++objects}`));
    return id;
  };
  const seen = new Set<string>();
  const state = { uses: 0, violations: [] as string[] };
  const hex = (b: BufferSource) =>
    Buffer.from(
      ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b),
    ).toString('hex');

  (subtle as any).importKey = async (...args: any[]) => {
    const key = await (origImport as any)(...args);
    if (args[0] === 'raw') raw.set(key, hex(args[1]));
    return key;
  };
  (subtle as any).encrypt = async (alg: any, key: CryptoKey, data: BufferSource) => {
    if (alg?.name === 'AES-GCM') {
      const id = `${idOf(key)}:${hex(alg.iv)}`;
      state.uses++;
      if (seen.has(id)) state.violations.push(id);
      seen.add(id);
    }
    return origEncrypt(alg, key, data);
  };
  return {
    get uses() {
      return state.uses;
    },
    get violations() {
      return state.violations;
    },
    uninstall() {
      (subtle as any).importKey = origImport;
      (subtle as any).encrypt = origEncrypt;
    },
  };
}

// ---------- waiting ----------

const tick = () => new Promise<void>((r) => setImmediate(r));

/** Waits until predicate() is true, or throws after timeoutMs of real time. */
export async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('waitFor timed out');
    await tick();
  }
}

/**
 * Waits until fingerprint() stops changing for quietMs of real time (the system went idle). Until finished() is
 * true the required quiet is stallMs, so a slow machine is not mistaken for idle while a stuck run still ends.
 */
export async function settle(
  fingerprint: () => unknown,
  quietMs = 150,
  timeoutMs = 10_000,
  finished: () => boolean = () => true,
  stallMs = quietMs,
): Promise<void> {
  const end = Date.now() + timeoutMs;
  let last = JSON.stringify(fingerprint());
  let since = Date.now();
  while (Date.now() - since < (finished() ? quietMs : stallMs)) {
    if (Date.now() > end) throw new Error('settle timed out: still changing');
    await new Promise((r) => setTimeout(r, 5));
    const now = JSON.stringify(fingerprint());
    if (now !== last) {
      last = now;
      since = Date.now();
    }
  }
}

/** Deterministic bytes for test files. */
export function patternBytes(n: number, seed: number): Uint8Array {
  const b = new Uint8Array(n);
  let x = (seed * 2654435761) >>> 0 || 1;
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    b[i] = x & 0xff;
  }
  return b;
}
