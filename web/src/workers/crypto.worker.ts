/// <reference lib="webworker" />
// Crypto worker (architecture.md 2): hosts the key schedule and the SenderEngine or ReceiverEngine, implements
// WorkerMethods, emits WorkerEvents and calls MainMethods for sink operations. Thin wiring over engine/ and
// rpc.ts; behaviour is covered by engine tests, crypto.worker.test.ts and e2e. Task WRK-CRYPTO.
// Raw keys, K_link and the private key live only in this module's state (crypto.md 10, security.md 1).
import { clearAeadKeyCache, decodeSig, encodePlainSig, openSig, sealSig } from '../engine/aead';
import { b64uDecode, b64uEncode } from '../engine/bytes';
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
import { SenderEngine } from '../engine/sender';
import { AppError } from '../flows/errors';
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

/** Data-channel plumbing: the real channel is on the main thread, frames cross as transferred ArrayBuffers. */
class PortChannel implements Channel {
  private reported = 0;
  private since = 0;
  private frame: ((f: Uint8Array) => void) | undefined;
  private drain: (() => void) | undefined;
  private close_: (() => void) | undefined;
  closed = false;
  constructor(private readonly rpc: Rpc) {}
  send(frame: Uint8Array): void {
    if (this.closed) throw new Error('channel closed');
    this.since += frame.length;
    const buf = ownBuffer(frame);
    this.rpc.emit('frameOut', { frame: buf }, [buf]);
  }
  get bufferedAmount(): number {
    return this.reported + this.since;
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
    this.since = 0;
  }
  drained(): void {
    this.drain?.();
  }
  gone(): void {
    this.closed = true;
    this.close_?.();
  }
}

class FileSource implements SourceFile {
  readonly size: number;
  readonly lastModified: number;
  readonly fileId = crypto.getRandomValues(new Uint8Array(16));
  constructor(
    readonly fileIdx: number,
    private readonly f: File,
  ) {
    this.size = f.size;
    this.lastModified = f.lastModified;
  }
  // A File is a snapshot: a changed or vanished file makes read() reject (NotReadableError), engine.md 3.
  stat(): Promise<{ size: number; lastModified: number }> {
    return Promise.resolve({ size: this.f.size, lastModified: this.f.lastModified });
  }
  async read(offset: number, length: number): Promise<Uint8Array> {
    const b = new Uint8Array(await this.f.slice(offset, offset + length).arrayBuffer());
    if (b.length !== length) throw new Error('short read');
    return b;
  }
}

const failReason = (r: string): FileFailReason =>
  (FILE_FAIL_REASONS as readonly string[]).includes(r) ? (r as FileFailReason) : 'write_failed';

/** Wires one worker (one transfer session). Exported for tests; the worker entry below calls it once. */
export function createWorkerHost(port: RpcPort): void {
  const rpc: Rpc = new RpcPeer<WorkerMethods, MainMethods, WorkerEvents, MainEvents>(port, {
    init: async (p) => {
      if (p.kLink.length !== 16 || p.slotId.length !== 16) throw new RangeError('bad link or slot length');
      s.kLink?.fill(0); // a replaced schedule is retired when the engine switches (attach)
      Object.assign(s, {
        role: p.role,
        kLink: p.kLink.slice(),
        slotId: p.slotId.slice(),
        proto: p.proto,
        eph: await generateEphemeral(),
        peerPk: undefined,
        ks: undefined,
        confirmed: false,
        sigSeq: 0n,
        lastSeq: -1n,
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
      if (!s.eph || !s.role || s.ks) throw new ProtocolError('bad_state');
      const f = decodeSig(d);
      if (f.kind !== 0 || f.msg.type !== 'hello') throw new ProtocolError('bad_kind');
      if (f.msg.proto !== s.proto) throw new AppError('proto_mismatch');
      const peerPk = b64uDecode(f.msg.pk);
      const ikm = await ecdh(s.eph.privateKey, peerPk);
      const mine = s.eph.publicRaw;
      const ks = await deriveKeySchedule({
        kLink: s.kLink as Uint8Array,
        slotId: s.slotId as Uint8Array,
        pkS: s.role === 's' ? mine : peerPk,
        pkR: s.role === 's' ? peerPk : mine,
        ikm,
      });
      ikm.fill(0);
      s.ks = ks;
      const tag = await confirmTag(ks, s.role);
      return { confirm: encodePlainSig({ type: 'confirm', tag: b64uEncode(tag) }) };
    },

    peerConfirm: async ({ d }) => {
      if (!s.ks || !s.role) throw new ProtocolError('bad_state');
      const f = decodeSig(d);
      if (f.kind !== 0 || f.msg.type !== 'confirm') throw new ProtocolError('bad_kind');
      const peer: Role = s.role === 's' ? 'r' : 's';
      // verifyConfirm compares with ctEqual (crypto.md 4).
      if (!(await verifyConfirm(s.ks, peer, b64uDecode(f.msg.tag))))
        throw new HandshakeError('confirm_failed');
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
      // Serialised so check -> open -> commit is atomic per message (signalling.ts SeqGuard rule).
      const run = s.openChain.then(async (): Promise<{ msg: SealedSigMessage }> => {
        const f = decodeSig(d);
        if (f.kind !== 1) throw new ProtocolError('bad_kind');
        if (f.seq <= s.lastSeq) throw new ProtocolError('replay');
        const dir = role === 's' ? 2 : 1;
        const msg = await openSig(ks.keys[role === 's' ? 'sig/r2s' : 'sig/s2r'], slotId, dir, f.seq, f.ct);
        s.lastSeq = f.seq;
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
            endSession();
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
      s.channel = new PortChannel(rpc);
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
    lastSeq: bigint;
    openChain: Promise<void>;
    engine: SenderEngine | ReceiverEngine | undefined;
    channel: PortChannel | undefined;
    attachedTo: PortChannel | undefined;
    attachedKs: KeySchedule | undefined;
  }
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
    lastSeq: -1n,
    openChain: Promise.resolve(),
    engine: undefined,
    channel: undefined,
    attachedTo: undefined,
    attachedKs: undefined,
  };

  /** Sealed traffic and engines need a confirmed key schedule (crypto.md 4). */
  function sealed(): { ks: KeySchedule; role: Role; slotId: Uint8Array } {
    if (!s.confirmed || !s.ks || !s.role || !s.slotId) throw new ProtocolError('bad_state');
    return { ks: s.ks, role: s.role, slotId: s.slotId };
  }

  /** Attach the engine to the open channel; a re-run handshake's confirmed schedule is passed as newKs (engine.md 6). */
  function attach(): void {
    const { engine, channel, ks } = s;
    if (!engine || !channel || !ks || !s.confirmed) return;
    if (s.attachedTo === channel && s.attachedKs === ks) return;
    const old = s.attachedKs;
    s.attachedTo = channel;
    s.attachedKs = ks;
    engine.attach(channel, ks).catch(fail);
    if (old && old !== ks) {
      retire(old);
      clearAeadKeyCache(); // Q13
    }
  }

  function fail(e: unknown): void {
    rpc.emit('error', toWireError(e));
    endSession();
  }

  /** Q13: drop every cached CryptoKey and wipe the raw keys (after the engine's last frame). */
  function endSession(): void {
    clearAeadKeyCache();
    if (s.ks) retire(s.ks);
    if (s.attachedKs && s.attachedKs !== s.ks) retire(s.attachedKs);
    s.eph = undefined;
    s.kLink?.fill(0);
  }

  function retire(ks: KeySchedule): void {
    setTimeout(() => {
      wipe(ks);
    }, WIPE_DELAY_MS);
  }

  rpc.on('frameIn', ({ frame }) => {
    s.channel?.in(frame);
  });
  rpc.on('buffered', ({ bytes }) => {
    s.channel?.buffered(bytes);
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
    const buf = ownBuffer(data);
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
  createWorkerHost(self as unknown as RpcPort);
}
