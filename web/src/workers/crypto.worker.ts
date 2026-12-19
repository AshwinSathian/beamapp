/// <reference lib="webworker" />
// Crypto worker (architecture.md 2): hosts the key schedule and the SenderEngine or ReceiverEngine, implements
// WorkerMethods, emits WorkerEvents and calls MainMethods for sink operations. Thin wiring over engine/ and
// rpc.ts; behaviour is covered by engine tests, crypto.worker.test.ts and e2e. Task WRK-CRYPTO.
// Raw keys, K_link and the private key live only in this module's state (crypto.md 10, security.md 1).
import { VERIFY_AFTER_SAVING } from '../app/verify';
import { clearAeadKeyCache, decodeSig, encodePlainSig, sealSig } from '../engine/aead';
import { b64uDecode, b64uEncode, ctEqual } from '../engine/bytes';
import { HandshakeError, ProtocolError } from '../engine/errors';
import {
  confirmTag,
  deriveKeySchedule,
  ecdh,
  generateEphemeral,
  sasEmoji,
  verifyConfirm,
  type KeySchedule,
  type Role,
} from '../engine/handshake';
import type { Channel, Clock, FileSink, SourceFile } from '../engine/io';
import { paginate } from '../engine/manifest';
import { FILE_FAIL_REASONS, type FileFailReason, type SealedSigMessage } from '../engine/messages';
import { ReceiverEngine } from '../engine/receiver';
import { P } from '../engine/params';
import { SenderEngine } from '../engine/sender';
import { AppError } from '../flows/errors';
import { openSealedSig, SeqGuard } from '../net/signalling';
import {
  RpcPeer,
  toWireError,
  type MainEvents,
  type MainMethods,
  type RpcPort,
  type WorkerEvents,
  type WorkerMethods,
} from './rpc';

// Key arrays are wiped this long after retirement: an engine may still be sealing a last frame (a cancel) with them.
const WIPE_DELAY_MS = 2000;
const clock: Clock = {
  now: () => Date.now(),
  setTimeout: (cb, ms) => setTimeout(cb, ms),
  clearTimeout: (h) => {
    clearTimeout(h as ReturnType<typeof setTimeout>);
  },
};

const wipe = (ks: KeySchedule): void => {
  ks.prk.fill(0);
  for (const k of Object.values(ks.keys)) k.fill(0);
};

/** A view spanning its whole buffer is transferred; a view into a larger buffer is copied first (frontend.md 7). */
function ownBuffer(b: Uint8Array): ArrayBuffer {
  if (b.byteOffset === 0 && b.byteLength === b.buffer.byteLength && b.buffer instanceof ArrayBuffer)
    return b.buffer;
  return b.slice().buffer;
}

type Rpc = RpcPeer<WorkerMethods, MainMethods, WorkerEvents, MainEvents>;

/** Bytes posted as `frameOut` that the main thread has not yet taken (relayed). Shared by every channel of a host. */
interface Queue {
  bytes: number;
}

/**
 * Data-channel plumbing: the real channel is on the main thread, frames cross as transferred ArrayBuffers.
 * bufferedAmount = the main thread's last report of the RTCDataChannel's buffer + frames still queued to it (E8).
 */
class PortChannel implements Channel {
  private reported = 0;
  private frame: ((f: Uint8Array) => void) | undefined;
  private drain: (() => void) | undefined;
  private close_: (() => void) | undefined;
  closed = false;
  constructor(
    private readonly rpc: Rpc,
    private readonly queue: Queue,
  ) {}
  send(frame: Uint8Array): void {
    if (this.closed) throw new Error('channel closed');
    this.queue.bytes += frame.length;
    const buf = ownBuffer(frame);
    this.rpc.emit('frameOut', { frame: buf }, [buf]);
  }
  get bufferedAmount(): number {
    return this.reported + this.queue.bytes;
  }
  onFrame(cb: (f: Uint8Array) => void): void {
    this.frame = cb;
  }
  onDrain(cb: () => void): void {
    this.drain = cb;
  }
  onClose(cb: () => void): void {
    this.close_ = cb;
  }
  close(): void {
    // The main thread owns the RTCDataChannel and closes it on the `error` / `done` events.
    this.closed = true;
  }
  // main -> worker events
  in(buf: ArrayBuffer): void {
    if (!this.closed) this.frame?.(new Uint8Array(buf));
  }
  buffered(bytes: number): void {
    this.reported = bytes;
    this.check();
  }
  /** A dropped frame is relayed without a `buffered` report, so the drain check runs here too. */
  relayed(): void {
    this.check();
  }
  drained(): void {
    this.drain?.();
  }
  gone(): void {
    this.closed = true;
    this.close_?.();
  }
  // io.ts: onDrain fires when bufferedAmount falls to the resume threshold or below.
  private check(): void {
    if (this.bufferedAmount <= P.transfer.sendResumeBufferedBytes) this.drain?.();
  }
}

/**
 * Firefox reads a picked file from disk at read time and keeps its snapshot size and lastModified, so an in-place
 * change mid-send is neither refused nor visible to stat() (audit E2; probed 2026-12-19: Chromium rejects the read
 * with NotReadableError, WebKit with NotFoundError and updates lastModified). There the bytes are checked instead.
 */
export const STALE_FILE_READS = typeof navigator !== 'undefined' && /\bFirefox\//.test(navigator.userAgent);
const CHUNK = P.frame.chunkPlaintext;

/** SHA-256 chain over a file's chunks in order: acc' = SHA-256(acc || chunk). */
async function chain(acc: Uint8Array, piece: Uint8Array): Promise<Uint8Array> {
  const m = new Uint8Array(acc.length + piece.length);
  m.set(acc);
  m.set(piece, acc.length);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', m));
}

export class FileSource implements SourceFile {
  readonly size: number;
  readonly lastModified: number;
  readonly fileId = crypto.getRandomValues(new Uint8Array(16));
  /** Chain over the bytes read in order from 0 (only when recheck is on and the file has several chunks). */
  private sent: Uint8Array | undefined;
  private upTo = 0;
  private same: boolean | undefined;
  constructor(
    readonly fileIdx: number,
    private readonly f: File,
    recheck = STALE_FILE_READS,
  ) {
    this.size = f.size;
    this.lastModified = f.lastModified;
    // A single read cannot mix two versions of a file, so a one-chunk file needs no recheck.
    if (recheck && f.size > CHUNK) this.sent = new Uint8Array(0);
  }
  // A File is a snapshot: a changed or vanished file makes read() reject (NotReadableError), engine.md 3. Where it
  // does not (STALE_FILE_READS), the stat before the final chunk re-reads the file: different bytes than were sent
  // report a different lastModified, which the engine turns into fileFailed{changed}.
  async stat(): Promise<{ size: number; lastModified: number }> {
    if (this.sent && this.upTo === this.size && this.same === undefined) this.same = await this.recheck();
    return { size: this.size, lastModified: this.lastModified + (this.same === false ? 1 : 0) };
  }
  async read(offset: number, length: number): Promise<Uint8Array> {
    // A length mismatch is left to the engine, which marks the file `changed` (sender.ts).
    const b = new Uint8Array(await this.f.slice(offset, offset + length).arrayBuffer());
    // The engine reads chunks one at a time in order; a re-read after a resume (offset < upTo) is not hashed again,
    // but it may carry bytes changed since the last recheck, so the next final stat rechecks again.
    if (this.sent && offset < this.upTo) this.same = undefined;
    if (this.sent && offset === this.upTo && b.length === length) {
      this.sent = await chain(this.sent, b);
      this.upTo += b.length;
    }
    return b;
  }
  private async recheck(): Promise<boolean> {
    let now: Uint8Array = new Uint8Array(0);
    // Chunk by chunk, the same pieces the send hashed.
    for (let off = 0; off < this.size; off += CHUNK) {
      const len = Math.min(CHUNK, this.size - off);
      const b = new Uint8Array(await this.f.slice(off, off + len).arrayBuffer());
      if (b.length !== len) return false;
      now = await chain(now, b);
    }
    return ctEqual(now, this.sent as Uint8Array);
  }
}

const failReason = (r: string): FileFailReason =>
  (FILE_FAIL_REASONS as readonly string[]).includes(r) ? (r as FileFailReason) : 'write_failed';

/** Wires one worker (one transfer session). Exported for tests; the worker entry below calls it once. */
export function createWorkerHost(port: RpcPort, o: { allowVerify?: boolean } = {}): void {
  const rpc: Rpc = new RpcPeer<WorkerMethods, MainMethods, WorkerEvents, MainEvents>(port, {
    init: async (p) => {
      live();
      if (p.kLink.length !== 16 || p.slotId.length !== 16) throw new RangeError('bad link or slot length');
      s.kLink?.fill(0);
      // A schedule no engine uses is retired now; one an engine still uses is retired when it switches (attach).
      if (s.ks && s.ks !== s.attachedKs) {
        retire(s.ks);
        clearAeadKeyCache(); // Q13
      }
      const eph = await generateEphemeral();
      live();
      s.gen++;
      s.guard = new SeqGuard(); // a re-handshake restarts seq from 0 with a NEW guard
      Object.assign(s, {
        role: p.role,
        kLink: p.kLink.slice(),
        slotId: p.slotId.slice(),
        proto: p.proto,
        eph,
        peerPk: undefined,
        ks: undefined,
        confirmed: false,
        sigSeq: 0n,
      } satisfies Partial<State>);
      // Byte copies were taken above; the caller's arrays can be dropped.
      return {
        hello: encodePlainSig({
          type: 'hello',
          pk: b64uEncode((s.eph as Eph).publicRaw),
          proto: p.proto,
          build: p.build,
        }),
      };
    },

    peerHello: async ({ d }) => {
      live();
      if (!s.eph || !s.role || s.ks) throw new ProtocolError('bad_state');
      const f = decodeSig(d);
      if (f.kind !== 0 || f.msg.type !== 'hello') throw new ProtocolError('bad_kind');
      if (f.msg.proto !== s.proto) throw new AppError('proto_mismatch');
      const peerPk = b64uDecode(f.msg.pk);
      // Captured at entry: a re-init or end while awaiting must not mix schedules (checked after every await).
      const { gen, eph, role, kLink, slotId } = s;
      const ikm = await ecdh(eph.privateKey, peerPk);
      const mine = eph.publicRaw;
      let ks: KeySchedule;
      try {
        stale(gen);
        ks = await deriveKeySchedule({
          kLink: kLink as Uint8Array,
          slotId: slotId as Uint8Array,
          pkS: role === 's' ? mine : peerPk,
          pkR: role === 's' ? peerPk : mine,
          ikm,
        });
      } finally {
        ikm.fill(0);
      }
      if (s.ended || gen !== s.gen || hasKs()) {
        wipe(ks);
        throw new ProtocolError('bad_state');
      }
      s.ks = ks;
      const tag = await confirmTag(ks, role);
      stale(gen);
      return { confirm: encodePlainSig({ type: 'confirm', tag: b64uEncode(tag) }) };
    },

    peerConfirm: async ({ d }) => {
      live();
      if (!s.ks || !s.role) throw new ProtocolError('bad_state');
      const ks = s.ks;
      const peer: Role = s.role === 's' ? 'r' : 's';
      try {
        const f = decodeSig(d);
        if (f.kind !== 0 || f.msg.type !== 'confirm') throw new ProtocolError('bad_kind');
        // verifyConfirm compares with ctEqual (crypto.md 4).
        if (!(await verifyConfirm(ks, peer, b64uDecode(f.msg.tag))))
          throw new HandshakeError('confirm_failed');
      } catch (e) {
        // A failed confirm is terminal: no retry against the same keys (crypto.md 4).
        s.engine?.cancel();
        endSession();
        throw e;
      }
      live();
      if (s.ks !== ks) throw new ProtocolError('bad_state'); // re-initialised while verifying
      s.confirmed = true;
      s.eph = undefined; // the private key is no longer needed
      attach();
      return { sas: sasEmoji(s.ks) };
    },

    sealSig: async ({ msg }) => {
      const { ks, role, slotId } = sealed();
      const seq = s.sigSeq++; // taken synchronously: a seq is never used twice
      const dir = role === 's' ? 1 : 2;
      return { d: await sealSig(ks.keys[role === 's' ? 'sig/s2r' : 'sig/r2s'], slotId, dir, seq, msg) };
    },

    openSig: ({ d }) => {
      const { ks, role, slotId } = sealed();
      const { guard, gen } = s; // captured per call: a later init cannot make this commit into its schedule
      // Serialised so check -> open -> commit is atomic per message.
      const run = s.openChain.then(async (): Promise<{ msg: SealedSigMessage }> => {
        stale(gen);
        const dirTag = role === 's' ? 2 : 1;
        const key = ks.keys[role === 's' ? 'sig/r2s' : 'sig/s2r'];
        const msg = await openSealedSig({ key, slotId, dirTag, guard }, d); // the guard is per call: a later init cannot commit into its schedule
        stale(gen); // never hand out a message once the session ended or was re-initialised
        return { msg };
      });
      s.openChain = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },

    startSender: ({ files, paths, dirs, text }) => {
      const { ks, role } = sealed();
      if (role !== 's' || s.engine) throw new ProtocolError('bad_state');
      let total = 0;
      const eng = new SenderEngine({
        ks,
        files: files.map((f, k) => new FileSource(k, f)),
        dirs,
        paths,
        ...(text !== undefined && { text }),
        clock,
        allowVerify: o.allowVerify ?? true,
        events: {
          onProgress: (done, acked, totalBytes) => {
            total = totalBytes;
            rpc.emit('progress', { doneBytes: done, ackedBytes: acked, totalBytes });
          },
          onFileFailed: (fileIdx, reason) => {
            rpc.emit('fileFailed', { fileIdx, reason: failReason(reason) });
          },
          onDone: () => {
            rpc.emit('progress', { doneBytes: total, ackedBytes: total, totalBytes: total });
            rpc.emit('done', {});
            // Not terminal: engine.md 3 rule 4 / 6 re-send done on a reconnect. The main thread ends the worker
            // with `cancel` once the receiver closed the channel (a no-op in engine state done).
          },
          onError: fail,
        },
      });
      s.engine = eng;
      attach();
      return Promise.resolve(null);
    },

    startReceiver: () => {
      const { ks, role } = sealed();
      if (role !== 'r' || s.engine) throw new ProtocolError('bad_state');
      s.engine = new ReceiverEngine({
        ks,
        clock,
        openSink: async (f, path) => {
          await rpc.call('sinkOpen', {
            fileIdx: f.i,
            segments: path,
            size: f.size,
            ...(f.mtime !== undefined && { mtime: f.mtime }),
          });
          return new MainSink(rpc, f.i);
        },
        events: {
          onManifest: (m) => {
            rpc.emit('manifest', { pages: paginate([...m.entries]) });
          },
          onText: (body) => {
            rpc.emit('text', { body });
          },
          onProgress: (written, total) => {
            rpc.emit('progress', { doneBytes: written, ackedBytes: written, totalBytes: total });
          },
          onFileDone: (fileIdx) => {
            rpc.emit('fileDone', { fileIdx });
          },
          onFileFailed: (fileIdx, reason) => {
            rpc.emit('fileFailed', { fileIdx, reason: failReason(reason) });
          },
          onDone: (digests) => {
            rpc.emit('done', {
              ...(digests && {
                digests: digests.map((d) => ({ fileIdx: d.fileIdx, blake3: b64uEncode(d.blake3) })),
              }),
            });
            endSession();
          },
          onError: fail,
        },
      });
      attach();
      return Promise.resolve(null);
    },

    channelOpened: () => {
      sealed();
      s.channel?.gone(); // a new channel replaces the old one
      s.channel = new PortChannel(rpc, queue);
      attach();
      return Promise.resolve(null);
    },

    accept: ({ verify }) => {
      if (!(s.engine instanceof ReceiverEngine)) throw new ProtocolError('bad_state');
      s.engine.accept({ verify });
      return Promise.resolve(null);
    },
    decline: () => {
      if (!(s.engine instanceof ReceiverEngine)) throw new ProtocolError('bad_state');
      s.engine.decline();
      return Promise.resolve(null);
    },
    cancel: () => {
      s.engine?.cancel();
      endSession();
      return Promise.resolve(null);
    },
  });

  interface Eph {
    privateKey: CryptoKey;
    publicRaw: Uint8Array;
  }
  interface State {
    role: Role | undefined;
    kLink: Uint8Array | undefined;
    slotId: Uint8Array | undefined;
    proto: number;
    eph: Eph | undefined;
    peerPk: Uint8Array | undefined;
    ks: KeySchedule | undefined;
    confirmed: boolean;
    sigSeq: bigint;
    guard: SeqGuard;
    gen: number;
    ended: boolean;
    openChain: Promise<void>;
    engine: SenderEngine | ReceiverEngine | undefined;
    channel: PortChannel | undefined;
    attachedTo: PortChannel | undefined;
    attachedKs: KeySchedule | undefined;
  }
  const queue: Queue = { bytes: 0 };
  const s: State = {
    role: undefined,
    kLink: undefined,
    slotId: undefined,
    proto: 0,
    eph: undefined,
    peerPk: undefined,
    ks: undefined,
    confirmed: false,
    sigSeq: 0n,
    guard: new SeqGuard(),
    gen: 0,
    ended: false,
    openChain: Promise.resolve(),
    engine: undefined,
    channel: undefined,
    attachedTo: undefined,
    attachedKs: undefined,
  };

  /** Sealed traffic and engines need a confirmed key schedule (crypto.md 4). */
  function sealed(): { ks: KeySchedule; role: Role; slotId: Uint8Array } {
    live();
    if (!s.confirmed || !s.ks || !s.role || !s.slotId) throw new ProtocolError('bad_state');
    return { ks: s.ks, role: s.role, slotId: s.slotId };
  }

  /** One worker = one session: after done, error or cancel every method refuses (bad_state). */
  function live(): void {
    if (s.ended) throw new ProtocolError('bad_state');
  }
  /** Read through a function so TS does not narrow s.ks across awaits. */
  function hasKs(): boolean {
    return s.ks !== undefined;
  }
  function stale(gen: number): void {
    if (s.ended || gen !== s.gen) throw new ProtocolError('bad_state');
  }

  /** Attach the engine to the open channel; a re-run handshake's confirmed schedule is passed as newKs (engine.md 6). */
  function attach(): void {
    const { engine, channel, ks } = s;
    if (!engine || !channel || channel.closed || !ks || !s.confirmed) return;
    if (s.attachedTo === channel && s.attachedKs === ks) return;
    const old = s.attachedKs;
    s.attachedTo = channel;
    s.attachedKs = ks;
    try {
      engine.attach(channel, ks).catch(fail);
    } catch (e) {
      fail(e); // a synchronous throw (key schedule reused) is a failure, not an unhandled exception
    }
    if (old && old !== ks) {
      retire(old);
      clearAeadKeyCache(); // Q13
    }
  }

  function fail(e: unknown): void {
    if (s.ended) return;
    rpc.emit('error', toWireError(e));
    endSession();
  }

  /**
   * Q13: terminal. State is cleared BEFORE the keys are retired, so nothing can use a key that is about to be
   * zero-filled; the engine keeps its own references for a last frame (a cancel). The channel is not closed here:
   * the pipe still needs it to send that frame, and the main thread closes the RTCDataChannel.
   */
  function endSession(): void {
    if (s.ended) return;
    const { ks, attachedKs } = s;
    s.ended = true;
    s.confirmed = false;
    s.ks = undefined;
    s.attachedKs = undefined;
    s.engine = undefined;
    s.channel = undefined;
    s.attachedTo = undefined;
    s.eph = undefined;
    s.peerPk = undefined;
    s.kLink?.fill(0);
    s.kLink = undefined;
    clearAeadKeyCache();
    if (ks) retire(ks);
    if (attachedKs && attachedKs !== ks) retire(attachedKs);
  }

  function retire(ks: KeySchedule): void {
    setTimeout(() => {
      wipe(ks);
    }, WIPE_DELAY_MS);
  }

  rpc.on('frameIn', ({ frame }) => {
    if (frame instanceof ArrayBuffer) s.channel?.in(frame);
  });
  rpc.on('buffered', ({ bytes }) => {
    if (Number.isSafeInteger(bytes) && bytes >= 0) s.channel?.buffered(bytes);
  });
  rpc.on('relayed', ({ bytes }) => {
    if (!Number.isSafeInteger(bytes) || bytes < 0) return;
    queue.bytes = Math.max(0, queue.bytes - bytes);
    s.channel?.relayed();
  });
  rpc.on('drain', () => {
    s.channel?.drained();
  });
  rpc.on('channelClosed', () => {
    s.channel?.gone();
  });
}

/** Receiver sink: every call crosses to the main thread (sinks run there). */
class MainSink implements FileSink {
  constructor(
    private readonly rpc: Rpc,
    private readonly fileIdx: number,
  ) {}
  async write(offset: number, data: Uint8Array): Promise<void> {
    // A COPY is transferred: the engine owns `data` after write resolves and still reads its length (frontend.md 7).
    const buf = data.slice().buffer;
    await this.rpc.call('sinkWrite', { fileIdx: this.fileIdx, offset, data: buf }, [buf]);
  }
  async close(): Promise<void> {
    await this.rpc.call('sinkClose', { fileIdx: this.fileIdx });
  }
  async abort(): Promise<void> {
    await this.rpc.call('sinkAbort', { fileIdx: this.fileIdx });
  }
}

// Worker entry. Under Vitest (no WorkerGlobalScope) the module is only imported.
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  // Q68: the page's CSP forbids the BLAKE3 WebAssembly, so a receiver's accept{verify:true} must not reach it.
  createWorkerHost(self as unknown as RpcPort, { allowVerify: VERIFY_AFTER_SAVING });
}
