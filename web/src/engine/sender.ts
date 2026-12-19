import { createBLAKE3, type IHasher } from 'hash-wasm';
import { clearAeadKeyCache, openCtrl, sealData, totalChunks } from './aead';
import { b64uEncode, ctEqual, utf8 } from './bytes';
import { ProtocolError } from './errors';
import type { KeySchedule } from './handshake';
import type { Channel, Clock, SourceFile } from './io';
import { deriveFileKey } from './kdf';
import { ManifestAssembler, paginate } from './manifest';
import type { CtrlAck, CtrlMessage, CtrlPosition, FileFailReason, ManifestEntry } from './messages';
import { P } from './params';
import {
  CTRL_BYTE_BUDGET,
  MIN_FRAME,
  Pipe,
  charge,
  before,
  checkOpen,
  maxDigestFiles,
  openMsg,
} from './pipe';

export interface SenderEvents {
  onProgress(sentBytes: number, ackedBytes: number, totalBytes: number): void;
  onFileFailed(fileIdx: number, reason: string): void;
  onDone(): void;
  onError(e: Error): void;
}

export interface SenderOptions {
  ks: KeySchedule;
  /** files[k].fileIdx === k; manifest entry i === k for files, then dirs after them. */
  files: SourceFile[];
  /** Empty directories to recreate, relative paths. */
  dirs: string[];
  /** paths[k] is the relative path of files[k]. */
  paths: string[];
  text?: string;
  clock: Clock;
  events: SenderEvents;
  /** false: an accept{verify:true} is treated as false (no digests, no WebAssembly). Default true. */
  allowVerify?: boolean;
}

export type SenderState = 'idle' | 'offering' | 'sending' | 'done' | 'failed' | 'cancelled';

const CH = P.frame.chunkPlaintext;

/** engine.md section 3 and 6. */
export class SenderEngine {
  private ks: KeySchedule;
  private readonly files: SourceFile[];
  private readonly offer: CtrlMessage[];
  /** prefix[k] = bytes of files before k; prefix[files.length] = total. */
  private readonly prefix: number[] = [0];
  private readonly pipe: Pipe;
  private readonly events: SenderEvents;

  private st: SenderState = 'idle';
  private over = false; // failed or cancelled: nothing more is processed or sent
  private attached = false;
  private epoch = 0;
  private accepted: { window: number; verify: boolean } | undefined;
  private doneMsg: CtrlMessage | undefined;
  private peerOpen = false;
  private minSeq = 0n;
  private inbox: Promise<void> = Promise.resolve();
  private queuedBytes = 0; // receiver frame bytes of the current channel not yet processed (Q21)
  private usedKeys: Uint8Array[]; // every data key this engine has run under: never come back to one

  private cur = { f: 0, c: 0 }; // next chunk to send
  private hi = { f: 0, c: 0 }; // highest position ever queued: no ack or position may pass it
  private lastAck = { f: 0, n: 0 };
  private inFlight: { f: number; c: number }[] = [];
  private failed = new Map<number, FileFailReason>();
  private awaitPos = false; // resume sent, position not yet received
  private mustStat = true; // stat before the first read after any attach
  private keys = new Map<number, Promise<Uint8Array>>();
  private hash: { f: number; c: number; h: IHasher } | undefined;
  private digests = new Map<number, Uint8Array>();
  private pumping = false;
  private again = false;
  private seals: Promise<void>[] = [];

  private readonly allowVerify: boolean;

  constructor(o: SenderOptions) {
    this.allowVerify = o.allowVerify !== false;
    this.ks = o.ks;
    this.usedKeys = [o.ks.keys['data/s2r'].slice()];
    this.files = o.files;
    this.events = o.events;
    if (o.paths.length !== o.files.length || o.files.some((f, k) => f.fileIdx !== k))
      throw new RangeError('files[k].fileIdx must equal k and paths[k] belongs to files[k]');
    if (o.text !== undefined && utf8(o.text).length > P.transfer.textMaxBytes)
      throw new RangeError('text exceeds transfer.textMaxBytes');
    // Q11/Q17: build in protocol.md 5 key order, omit an unusable mtime, and check every manifest limit now with the
    // receiver's own assembler, so an oversized path or entry fails here and not as a mid-transfer error.
    const entries: ManifestEntry[] = o.files.map((f, k) => {
      const e: ManifestEntry = {
        i: k,
        kind: 'file',
        id: b64uEncode(f.fileId),
        path: (o.paths[k] as string).normalize('NFC'),
        size: f.size,
      };
      if (Number.isSafeInteger(f.lastModified) && f.lastModified >= 0) e.mtime = f.lastModified;
      return e;
    });
    o.dirs.forEach((d, j) => entries.push({ i: o.files.length + j, kind: 'dir', path: d.normalize('NFC') }));
    if (entries.length > P.manifest.maxEntries) throw new ProtocolError('bad_manifest');
    const pages = paginate(entries);
    const dry = new ManifestAssembler();
    for (const p of pages) dry.add(p);
    this.offer = [...(o.text !== undefined ? [{ type: 'text' as const, body: o.text }] : []), ...pages];
    for (const f of o.files) this.prefix.push((this.prefix[this.prefix.length - 1] as number) + f.size);
    this.pipe = new Pipe(
      1,
      () => this.ks.keys['ctrl/s2r'],
      (e) => {
        this.fatal(e);
      },
    );
  }

  /**
   * First channel or a reconnect (engine.md 6): sends open, then the offer (text, manifest) until accepted, then
   * resume. ks: the key schedule of a re-run handshake (epoch and seq counters restart at 0 under it).
   */
  attach(channel: Channel, newKs?: KeySchedule): Promise<void> {
    if (this.over) return Promise.resolve();
    // A key schedule equal to the current one is not new: resetting epoch and seq would reuse (key, nonce).
    const ks = newKs && !ctEqual(newKs.keys['data/s2r'], this.ks.keys['data/s2r']) ? newKs : undefined;
    if (ks) {
      if (this.usedKeys.some((k) => ctEqual(k, ks.keys['data/s2r'])))
        throw new RangeError('attach: key schedule reused');
      this.usedKeys.push(ks.keys['data/s2r'].slice());
      // Q13: a replaced key schedule must not leave the old CryptoKeys cached.
      this.ks = ks;
      clearAeadKeyCache();
      this.keys.clear();
      this.minSeq = 0n;
      this.epoch = 0;
    } else if (this.attached) this.epoch++; // never reused under these keys
    this.attached = true;
    const g = this.pipe.attach(channel, ks !== undefined);
    this.peerOpen = false;
    this.inFlight = [];
    this.seals = [];
    this.awaitPos = false;
    this.queuedBytes = 0;
    channel.onFrame((f) => {
      if (this.over || g !== this.pipe.gen) return;
      // The receiver's frames are acks and a few control messages; a flood is a protocol violation (engine.md 5, Q21).
      if (
        f.length < MIN_FRAME ||
        f.length > P.frame.maxMessage ||
        (this.queuedBytes += charge(f)) > CTRL_BYTE_BUDGET
      ) {
        this.fatal(new ProtocolError('bad_message'));
        return;
      }
      this.inbox = this.inbox
        .then(() => this.step(f, g))
        .catch((e: unknown) => {
          this.fatal(asError(e));
        })
        .finally(() => {
          if (g === this.pipe.gen) this.queuedBytes -= charge(f);
        });
    });
    channel.onDrain(() => {
      if (g === this.pipe.gen) void this.pump();
    });
    channel.onClose(() => {
      if (g === this.pipe.gen) this.pipe.dead = true;
    });
    this.pipe.ctrl(openMsg(this.ks));
    if (this.st === 'done' && this.doneMsg) this.pipe.ctrl(this.doneMsg);
    else if (!this.accepted) {
      this.st = 'offering';
      for (const m of this.offer) this.pipe.ctrl(m);
    } else {
      this.st = 'sending';
      this.awaitPos = true;
      this.mustStat = true;
      this.pipe.ctrl({ type: 'resume', epoch: this.epoch });
    }
    return this.pipe.flushed();
  }

  cancel(): void {
    if (this.over || this.st === 'done') return;
    this.st = 'cancelled';
    this.pipe.ctrl({ type: 'cancel', reason: 'user' });
    this.end();
  }

  get state(): SenderState {
    return this.st;
  }

  // ---------- inbound (receiver to sender), strictly one at a time ----------

  private async step(frame: Uint8Array, g: number): Promise<void> {
    if (this.stale(g)) return;
    const { seq, msg } = await openCtrl(this.ks.keys['ctrl/r2s'], 2, frame, this.minSeq);
    if (this.stale(g)) return;
    this.minSeq = seq + 1n;
    if (msg.type === 'open') {
      if (this.peerOpen) throw new ProtocolError('bad_state');
      checkOpen(this.ks, msg);
      this.peerOpen = true;
      return;
    }
    if (!this.peerOpen) throw new ProtocolError('bad_state');
    if (this.st === 'done') return; // a late ack after done
    switch (msg.type) {
      case 'accept':
        if (this.st !== 'offering') return; // repeated accept
        // The digests must fit one done frame; refuse rather than send done without them (Q-digest).
        if (msg.verify && this.allowVerify && this.files.length > maxDigestFiles)
          throw new ProtocolError('bad_message');
        this.accepted = { window: msg.window, verify: msg.verify && this.allowVerify };
        this.st = 'sending';
        this.mustStat = true;
        void this.pump();
        return;
      case 'decline':
        if (this.st !== 'offering') throw new ProtocolError('bad_state');
        this.st = 'cancelled';
        this.end();
        this.events.onError(new ProtocolError('declined'));
        return;
      case 'ack':
        this.onAck(msg);
        return;
      case 'position':
        this.onPosition(msg);
        return;
      case 'fileFailed':
        // engine.md 3 rule 5. 'changed' and 'unreadable' are ours to report, never the receiver's.
        if (msg.reason !== 'too_large_for_sink' && msg.reason !== 'write_failed')
          throw new ProtocolError('bad_message');
        if (msg.fileIdx >= this.files.length) throw new ProtocolError('bad_message');
        // A new failure for a file already acked past cannot be true; a repeat of a known one is harmless.
        if (msg.fileIdx < this.lastAck.f && !this.failed.has(msg.fileIdx))
          throw new ProtocolError('bad_message');
        this.markFailed(msg.fileIdx, msg.reason);
        void this.pump();
        return;
      case 'cancel':
        this.st = 'cancelled';
        this.end();
        this.events.onError(new ProtocolError('cancelled')); // reason is untrusted text: never surfaced
        return;
      default:
        throw new ProtocolError('unexpected_ctrl');
    }
  }

  private checkPos(f: number, n: number): void {
    const len = this.files.length;
    const file = this.files[f];
    const ok = f === len ? n === 0 : file !== undefined && n < totalChunks(file.size);
    // Never before what was acked, never past what was sent.
    if (!ok || before(f, n, this.lastAck.f, this.lastAck.n) || before(this.hi.f, this.hi.c, f, n))
      throw new ProtocolError('bad_message');
  }

  private onAck(m: CtrlAck): void {
    if (this.awaitPos) return; // position supersedes any ack that was already in flight; it may be stale
    if (this.st === 'offering' && this.files.length > 0) throw new ProtocolError('bad_state');
    this.checkPos(m.fileIdx, m.next);
    this.lastAck = { f: m.fileIdx, n: m.next };
    this.pruneKeys();
    while (this.inFlight[0] && before(this.inFlight[0].f, this.inFlight[0].c, m.fileIdx, m.next))
      this.inFlight.shift();
    this.progress();
    if (m.fileIdx === this.files.length) this.finish();
    else void this.pump();
  }

  private onPosition(m: CtrlPosition): void {
    if (!this.awaitPos) throw new ProtocolError('bad_state');
    this.checkPos(m.fileIdx, m.next);
    this.awaitPos = false;
    this.lastAck = { f: m.fileIdx, n: m.next };
    this.pruneKeys();
    this.inFlight = [];
    this.cur = { f: m.fileIdx, c: m.next };
    this.skipFailed();
    // A fileFailed we sent may have died with the old channel; the receiver is still waiting at that file.
    for (const [k, r] of [...this.failed].sort((a, b) => a[0] - b[0]))
      if (k >= m.fileIdx && (r === 'changed' || r === 'unreadable'))
        this.pipe.ctrl({ type: 'fileFailed', fileIdx: k, reason: r });
    this.mustStat = true;
    this.progress();
    if (m.fileIdx === this.files.length) this.finish();
    else void this.pump();
  }

  /** The final ack (engine.md 3 rule 4): send done, then report. Failed files count as passed. */
  private finish(): void {
    if (this.cur.f < this.files.length) throw new ProtocolError('bad_state'); // receiver claims more than we sent
    this.st = 'done';
    let msg: CtrlMessage = { type: 'done' };
    if (this.accepted?.verify) {
      // One digest per delivered file; the count was bounded by maxDigestFiles when accept arrived.
      const digests: { fileIdx: number; blake3: string }[] = [];
      for (const [k, d] of [...this.digests].sort((a, b) => a[0] - b[0]))
        if (!this.failed.has(k)) digests.push({ fileIdx: k, blake3: b64uEncode(d) });
      msg = { type: 'done', digests };
    }
    this.doneMsg = msg;
    this.pipe.ctrl(msg);
    this.events.onDone();
    clearAeadKeyCache();
  }

  // ---------- sending loop ----------

  private pump(): Promise<void> {
    if (this.pumping) {
      this.again = true;
      return Promise.resolve();
    }
    this.pumping = true;
    return (async () => {
      try {
        do {
          this.again = false;
          await this.run(this.pipe.gen);
        } while (this.hasMore());
      } catch (e) {
        this.fatal(asError(e));
      } finally {
        this.pumping = false;
      }
    })();
  }

  /** Methods, not field reads: state changes across awaits, which flow analysis cannot see. */
  private hasMore(): boolean {
    return this.again;
  }

  private stale(g: number): boolean {
    return this.over || g !== this.pipe.gen;
  }

  private live(g: number): boolean {
    return g === this.pipe.gen && !this.pipe.dead && !this.over;
  }

  private async run(g: number): Promise<void> {
    while (this.live(g)) {
      if (this.st !== 'sending' || this.awaitPos || !this.accepted || !this.pipe.ch) return;
      const { f, c } = this.cur;
      if (f >= this.files.length) return; // everything sent: wait for the final ack
      if (this.inFlight.length >= this.accepted.window) return; // an ack reopens the window
      if (this.pipe.ch.bufferedAmount > P.transfer.sendPauseBufferedBytes) return; // onDrain resumes
      await this.sendChunk(f, c, g);
    }
  }

  private fileKey(f: number): Promise<Uint8Array> {
    let k = this.keys.get(f);
    if (!k) {
      const src = this.files[f] as SourceFile;
      this.keys.set(f, (k = deriveFileKey(this.ks.keys['data/s2r'], src.fileId)));
    }
    return k;
  }

  private async check(src: SourceFile): Promise<'ok' | 'changed' | 'unreadable'> {
    try {
      const s = await src.stat();
      return s.size === src.size && s.lastModified === src.lastModified ? 'ok' : 'changed';
    } catch {
      return 'unreadable';
    }
  }

  // engine.md 3 rule 2: a rejected read is unreadable, unless a stat() right after it shows the file changed
  // (WebKit rejects reads of a File modified since it was picked and reports the new lastModified).
  private async readFailed(src: SourceFile, f: number, same: () => boolean): Promise<void> {
    if (!same()) return;
    const r = await this.check(src);
    if (same()) this.markFailed(f, r === 'changed' ? 'changed' : 'unreadable', true);
  }

  /** Incremental BLAKE3 of the bytes in send order; after a rewind it is rebuilt by re-reading the file head. */
  private async hashChunk(src: SourceFile, f: number, c: number, pt: Uint8Array): Promise<void> {
    let h = this.hash;
    if (h?.f !== f || h.c !== c) {
      const nh = { f, c: 0, h: await createBLAKE3() };
      for (let i = 0; i < c; i++) {
        nh.h.update(await src.read(i * CH, CH));
        nh.c++;
      }
      h = nh;
      this.hash = h;
    }
    h.h.update(pt);
    h.c++;
  }

  private async sendChunk(f: number, c: number, g: number): Promise<void> {
    const src = this.files[f] as SourceFile;
    const last = c === totalChunks(src.size) - 1;
    // After every await the world may have moved on (reattach, receiver fileFailed, cancel): then do nothing.
    const same = () =>
      this.live(g) && this.st === 'sending' && !this.awaitPos && this.cur.f === f && this.cur.c === c;
    const key = await this.fileKey(f);
    if (!same()) return;
    if (this.mustStat || c % P.transfer.sourceRecheckChunks === 0) {
      this.mustStat = false;
      const r = await this.check(src);
      if (!same()) return;
      if (r !== 'ok') {
        this.markFailed(f, r, true);
        return;
      }
    }
    const len = last ? src.size - c * CH : CH;
    let pt: Uint8Array;
    try {
      pt = await src.read(c * CH, len);
    } catch {
      await this.readFailed(src, f, same);
      return;
    }
    if (!same()) return;
    if (pt.length !== len) {
      this.markFailed(f, 'changed', true); // the file shrank or grew
      return;
    }
    if (this.accepted?.verify) {
      try {
        await this.hashChunk(src, f, c, pt);
      } catch {
        await this.readFailed(src, f, same); // the hash re-reads the file head after a rewind
        return;
      }
      if (!same()) return;
    }
    if (last) {
      // engine.md 3 rule 2: a file that changed between periodic rechecks must not complete as a mix.
      const r = await this.check(src);
      if (!same()) return;
      if (r !== 'ok') {
        this.markFailed(f, r, true);
        return;
      }
    }
    // No await between the checks above and queuing the frame.
    const sealed = sealData({
      fileKey: key,
      fileId: src.fileId,
      fileIdx: f,
      epoch: this.epoch,
      chunkIdx: c,
      fileSize: src.size,
      plaintext: pt,
    });
    this.inFlight.push({ f, c });
    if (last) {
      if (this.hash?.f === f && this.accepted?.verify) this.digests.set(f, this.hash.h.digest('binary'));
      this.hash = undefined;
      this.setCur(f + 1, 0);
      this.skipFailed();
    } else this.setCur(f, c + 1);
    this.seals.push(this.pipe.emit(sealed, g));
    while (this.seals.length >= P.transfer.encryptInFlight) await this.seals.shift();
  }

  /**
   * Records a failed file once, tells the peer when we are the one who found it, and moves on.
   * Frames already queued for it are dropped by the receiver (engine.md 4 rule 1).
   */
  private markFailed(f: number, reason: FileFailReason, announce = false): void {
    if (!this.failed.has(f)) {
      this.failed.set(f, reason);
      if (announce) this.pipe.ctrl({ type: 'fileFailed', fileIdx: f, reason });
      this.events.onFileFailed(f, reason);
    }
    this.digests.delete(f);
    if (this.hash?.f === f) this.hash = undefined;
    this.skipFailed();
  }

  private skipFailed(): void {
    while (this.cur.f < this.files.length && this.failed.has(this.cur.f)) this.setCur(this.cur.f + 1, 0);
  }

  private setCur(f: number, c: number): void {
    this.cur = { f, c };
    if (before(this.hi.f, this.hi.c, f, c)) this.hi = { f, c };
  }

  /** Key material of files before the acked position is not needed again. */
  private pruneKeys(): void {
    for (const k of this.keys.keys()) if (k < this.lastAck.f) this.keys.delete(k);
  }

  private bytesAt(f: number, c: number): number {
    const file = this.files[f];
    const base = this.prefix[f] as number;
    return file ? base + Math.min(c * CH, file.size) : base;
  }

  private progress(): void {
    const total = this.prefix[this.files.length] as number;
    const acked = this.bytesAt(this.lastAck.f, this.lastAck.n);
    this.events.onProgress(Math.max(acked, this.bytesAt(this.cur.f, this.cur.c)), acked, total);
  }

  // ---------- end of life ----------

  private end(): void {
    this.over = true;
    clearAeadKeyCache();
  }

  private fatal(e: Error): void {
    if (this.over || this.st === 'done') return;
    this.st = 'failed';
    this.pipe.ctrl({ type: 'cancel', reason: 'error' });
    this.end();
    this.events.onError(e);
  }
}

const asError = (e: unknown): Error => (e instanceof Error ? e : new Error('engine error'));
