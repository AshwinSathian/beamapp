import { clearAeadKeyCache, openCtrl, openData } from './aead';
import { b64uDecode, ctEqual } from './bytes';
import { ProtocolError, SinkError } from './errors';
import { FrameType, decodeFrame } from './frames';
import type { KeySchedule } from './handshake';
import type { Channel, Clock, FileSink } from './io';
import { deriveFileKey } from './kdf';
import { ManifestAssembler } from './manifest';
import type { CtrlDone, CtrlManifest, FileFailReason, ManifestFileEntry } from './messages';
import { PathAllocator, splitAndSanitize } from './names';
import { P } from './params';
import {
  CTRL_BYTE_BUDGET,
  DATA_SLACK,
  MIN_FRAME,
  Pipe,
  charge,
  checkOpen,
  maxDigestFiles,
  openMsg,
} from './pipe';

export interface ReceiverEvents {
  onManifest(m: ManifestAssembler): void;
  onText(body: string): void;
  onProgress(writtenBytes: number, totalBytes: number): void;
  onFileDone(fileIdx: number): void;
  onFileFailed(fileIdx: number, reason: string): void;
  onDone(digests?: { fileIdx: number; blake3: Uint8Array }[]): void;
  onError(e: Error): void;
}

export interface ReceiverOptions {
  ks: KeySchedule;
  clock: Clock;
  /** path: sanitised, deduplicated segments from PathAllocator. */
  openSink: (f: ManifestFileEntry, path: string[]) => Promise<FileSink>;
  events: ReceiverEvents;
}

const CH = P.frame.chunkPlaintext;

/** engine.md section 4 to 6. */
export class ReceiverEngine {
  private ks: KeySchedule;
  private readonly o: ReceiverOptions;
  private readonly pipe: Pipe;

  // Lifecycle. `closing`: the user cancelled, later frames are dropped while earlier ones drain in order.
  // `over`: failed, cancelled or declined. `finished`: done was accepted; only open and a repeated done remain.
  private closing = false;
  private over = false;
  private finished = false;
  private peerOpen = false;
  private minSeq = 0n;
  private inbox: Promise<void> = Promise.resolve();
  private queuedData = 0; // DATA frames of the current channel received and not yet processed (engine.md 5, Q21)
  private queuedBytes = 0; // control frame bytes of the current channel received and not yet processed

  private asm: ManifestAssembler | undefined; // first manifest, still arriving
  private re: ManifestAssembler | undefined; // a repeat of it after a reconnect
  private manifest: ManifestAssembler | undefined;
  private files: readonly ManifestFileEntry[] = [];
  private paths: string[][] = []; // by entry index i
  /** Files whose path cannot be placed (sinks.md 5 rules 1 and 5): each fails alone, with its local reason. */
  private unplaceable = new Map<number, 'bad_path' | 'path_too_long'>();
  private textSeen = false;
  private accepted: { verify: boolean } | undefined;

  private pos = { fileIdx: 0, next: 0 };
  private sink: { f: number; s: FileSink; written: number } | undefined;
  private failed = new Map<number, FileFailReason>();
  private written = 0;
  private sinceAck = 0;
  private ackTimer: unknown;
  private finalSent = false;
  private keys = new Map<number, Promise<{ id: Uint8Array; key: Uint8Array }>>();
  private usedKeys: Uint8Array[]; // every data key this engine has run under: never come back to one (nonce reuse)
  private delivered = new Set<number>(); // files that completed rule 4

  constructor(o: ReceiverOptions) {
    this.o = o;
    this.ks = o.ks;
    this.usedKeys = [o.ks.keys['data/s2r'].slice()];
    this.pipe = new Pipe(
      2,
      () => this.ks.keys['ctrl/r2s'],
      (e) => {
        this.fatal(e);
      },
    );
  }

  /** First channel or a reconnect (engine.md 6). ks: the key schedule of a re-run handshake. */
  attach(channel: Channel, newKs?: KeySchedule): Promise<void> {
    if (this.over) return Promise.resolve();
    // A key schedule equal to the current one is not new: resetting seq would reuse (key, nonce). Q-attach.
    const ks = newKs && !ctEqual(newKs.keys['data/s2r'], this.ks.keys['data/s2r']) ? newKs : undefined;
    if (ks) {
      if (this.usedKeys.some((k) => ctEqual(k, ks.keys['data/s2r'])))
        throw new RangeError('attach: key schedule reused');
      this.usedKeys.push(ks.keys['data/s2r'].slice());
      // Q13: a replaced key schedule must not leave the old CryptoKeys cached. Position and sinks are kept.
      this.ks = ks;
      clearAeadKeyCache();
      this.keys.clear();
      this.minSeq = 0n;
    }
    if (this.closing) {
      // The cancel{user} queued under the old channel is dropped by the Pipe: say it again, do not resume.
      // The sender rejects any frame before `open` (bad_state), so open goes first (Q34, crypto.md 8).
      const g = this.pipe.attach(channel, ks !== undefined);
      channel.onClose(() => {
        if (g === this.pipe.gen) this.pipe.dead = true;
      });
      this.pipe.ctrl(openMsg(this.ks));
      this.pipe.ctrl({ type: 'cancel', reason: 'user' });
      return this.pipe.flushed();
    }
    const g = this.pipe.attach(channel, ks !== undefined);
    this.queuedData = 0;
    this.queuedBytes = 0;
    this.peerOpen = false;
    this.asm = undefined; // a partial manifest is assembled again from the repeated offer
    this.re = undefined;
    channel.onFrame((f) => {
      if (this.closing || this.over || g !== this.pipe.gen) return;
      // engine.md 5, Q21: DATA frames against the window, control frames by bytes.
      if (f.length < MIN_FRAME || f.length > P.frame.maxMessage) {
        this.fatal(new ProtocolError('bad_message'));
        return;
      }
      const isData = f[1] === FrameType.DATA;
      const over = isData
        ? ++this.queuedData > P.transfer.windowChunks + DATA_SLACK
        : (this.queuedBytes += charge(f)) > CTRL_BYTE_BUDGET;
      if (over) {
        this.fatal(new ProtocolError('bad_message'));
        return;
      }
      this.inbox = this.inbox
        .then(() => this.step(f, g))
        .catch((e: unknown) => {
          this.fatal(asError(e));
        })
        .finally(() => {
          if (g !== this.pipe.gen) return;
          if (isData) this.queuedData--;
          else this.queuedBytes -= charge(f);
        });
    });
    channel.onClose(() => {
      if (g === this.pipe.gen) this.pipe.dead = true;
    });
    this.pipe.ctrl(openMsg(this.ks));
    return this.pipe.flushed();
  }

  /** User pressed Save and the sink layer is ready. verify: ask for BLAKE3 digests (sinks.md 6). */
  accept(opts?: { verify?: boolean }): void {
    if (this.over || this.closing) return;
    if (!this.manifest) throw new Error('accept before the manifest is complete');
    if (this.files.length === 0) return; // nothing to accept: the final ack was sent with the manifest
    if (opts?.verify && this.files.length > maxDigestFiles)
      throw new RangeError('verify: too many files for done');
    this.accepted = { verify: opts?.verify === true };
    this.sendAccept();
  }

  decline(): void {
    if (this.over || this.closing || this.accepted) return;
    this.pipe.ctrl({ type: 'decline' });
    this.end();
  }

  cancel(): void {
    if (this.over || this.closing || this.finished) return;
    this.closing = true;
    this.pipe.ctrl({ type: 'cancel', reason: 'user' });
    // After the frames already received, so an open sink is aborted and no write is cut short.
    this.inbox = this.inbox
      .then(async () => {
        await this.abortSink().catch(() => undefined);
        this.end();
      })
      .catch(() => undefined);
  }

  get position(): { fileIdx: number; next: number } {
    return { ...this.pos };
  }

  // ---------- inbound, strictly one frame at a time ----------

  private async step(frame: Uint8Array, g: number): Promise<void> {
    if (this.stale(g)) return; // includes closing: only the write in progress finishes before the abort
    if (frame[1] === FrameType.DATA) return this.data(frame);
    const { seq, msg } = await openCtrl(this.ks.keys['ctrl/s2r'], 1, frame, this.minSeq);
    if (this.stale(g)) return;
    this.minSeq = seq + 1n;
    if (msg.type === 'open') {
      if (this.peerOpen) throw new ProtocolError('bad_state');
      checkOpen(this.ks, msg);
      this.peerOpen = true;
      return;
    }
    if (!this.peerOpen) throw new ProtocolError('bad_state');
    if (this.finished && msg.type !== 'done') return;
    switch (msg.type) {
      case 'text':
        if (!this.textSeen) {
          this.textSeen = true;
          this.o.events.onText(msg.body);
        }
        return;
      case 'manifest':
        // Q16: the assembler measures the rebuilt object, so bound the wire size too. Frames cap a plaintext at
        // ctrlMaxPlaintext, so the parse above is already bounded; the type is only known after it.
        if (decodeFrame(frame).header.ctLen - P.frame.tagLen > P.manifest.pageMaxBytes)
          throw new ProtocolError('bad_manifest');
        this.onManifestPage(msg);
        return;
      case 'resume':
        if (!this.accepted || !this.manifest) throw new ProtocolError('bad_state');
        // A refusal that died with the old channel: tell the sender before it learns the position (it rejects a
        // fileFailed for a file it already acked past). Repeats are idempotent there.
        for (const [k, r] of [...this.failed].sort((a, b) => a[0] - b[0]))
          if (r === 'too_large_for_sink') this.pipe.ctrl({ type: 'fileFailed', fileIdx: k, reason: r });
        this.pipe.ctrl({ type: 'position', fileIdx: this.pos.fileIdx, next: this.pos.next });
        return;
      case 'fileFailed':
        return this.onSenderFailed(msg.fileIdx, msg.reason);
      case 'cancel':
        await this.abortSink().catch(() => undefined);
        this.end();
        this.o.events.onError(new ProtocolError('cancelled')); // reason is untrusted text: never surfaced
        return;
      case 'done':
        this.onDone(msg);
        return;
      default:
        throw new ProtocolError('unexpected_ctrl');
    }
  }

  private onManifestPage(page: CtrlManifest): void {
    if (this.manifest) {
      // Repeat after a reconnect: must equal the accepted manifest; no second onManifest (engine.md 4).
      const re = (this.re ??= new ManifestAssembler());
      re.add(page);
      if (!re.complete) return;
      this.re = undefined;
      const a = this.manifest.entries;
      const b = re.entries;
      if (a.length !== b.length || a.some((e, i) => JSON.stringify(e) !== JSON.stringify(b[i])))
        throw new ProtocolError('bad_manifest');
      if (this.accepted) this.sendAccept(); // our accept may have died with the old channel
      if (this.files.length === 0) {
        this.finalSent = false; // the final ack may have died too; nothing else would repeat it
        this.maybeFinish();
      }
      return;
    }
    const asm = (this.asm ??= new ManifestAssembler());
    asm.add(page);
    if (!asm.complete) return;
    this.asm = undefined;
    // Q18: every path goes through the sanitiser before any sink sees it. The assembler already bounded names,
    // paths and depth, which must happen before allocate (renamed-chain cost grows with name length).
    const alloc = new PathAllocator();
    for (const e of asm.entries) {
      try {
        this.paths[e.i] = alloc.allocate(splitAndSanitize(e.path), e.kind);
      } catch (err) {
        // sinks.md 5: a file whose path cannot be placed (rule 1 bad_path, rule 5 path_too_long) fails alone;
        // anything else, and any directory, rejects the manifest.
        if (
          err instanceof SinkError &&
          (err.code === 'path_too_long' || err.code === 'bad_path') &&
          e.kind === 'file'
        )
          this.unplaceable.set(e.i, err.code);
        else throw err;
      }
    }
    this.manifest = asm;
    this.files = asm.files;
    this.o.events.onManifest(asm);
    this.maybeFinish(); // a session without files needs no accept (engine.md 4 rule 6)
  }

  private sendAccept(): void {
    this.pipe.ctrl({
      type: 'accept',
      window: P.transfer.windowChunks,
      verify: this.accepted?.verify === true,
    });
  }

  private fileMaterial(f: number): Promise<{ id: Uint8Array; key: Uint8Array }> {
    let m = this.keys.get(f);
    if (!m) {
      const id = b64uDecode((this.files[f] as ManifestFileEntry).id);
      this.keys.set(f, (m = deriveFileKey(this.ks.keys['data/s2r'], id).then((key) => ({ id, key }))));
    }
    return m;
  }

  /** engine.md 4 rules 1 to 6 for one DATA frame. */
  private async data(frame: Uint8Array): Promise<void> {
    if (!this.peerOpen || !this.accepted || !this.manifest) throw new ProtocolError('bad_state');
    if (this.finished || this.closing) return;
    const { header } = decodeFrame(frame);
    const f = this.pos.fileIdx;
    const c = header.chunkIdx;
    // Rule 1: lower is a resend of something already written; higher is a gap.
    if (header.fileIdx < f || (header.fileIdx === f && c < BigInt(this.pos.next))) return;
    if (f >= this.files.length || header.fileIdx !== f || c !== BigInt(this.pos.next))
      throw new ProtocolError('gap');
    const entry = this.files[f] as ManifestFileEntry;
    const { id, key } = await this.fileMaterial(f);
    const { plaintext } = await openData({ fileKey: key, fileId: id, fileSize: entry.size, frame }); // rule 2

    let sk = this.sink;
    if (sk?.f !== f) {
      // Lazily, when the first chunk is about to be written.
      try {
        if (this.unplaceable.has(f)) throw new SinkError('too_large_for_sink');
        const s = await this.o.openSink(entry, this.paths[f] as string[]);
        if (this.isOver()) {
          await s.abort().catch(() => undefined); // nobody owns it any more
          return;
        }
        sk = { f, s, written: 0 };
      } catch (e) {
        if (this.isOver()) return;
        if (e instanceof SinkError && e.code === 'too_large_for_sink') {
          this.refuse(f);
          return;
        }
        return this.writeFailed(f, e);
      }
      this.sink = sk;
    }
    try {
      await sk.s.write(Number(c) * CH, plaintext); // rule 3
    } catch (e) {
      return this.writeFailed(f, e);
    }
    if (this.isOver()) return;
    sk.written += plaintext.length;
    this.written += plaintext.length;

    if (!header.isFinal) {
      this.pos.next++; // rule 4: only after write resolved
      this.noteProgress();
      return;
    }
    if (sk.written !== entry.size) throw new ProtocolError('size_mismatch');
    try {
      await sk.s.close();
    } catch (e) {
      return this.writeFailed(f, e);
    }
    this.sink = undefined; // closed: a cancel landing now must not abort it
    if (this.isOver()) return;
    this.delivered.add(f);
    this.o.events.onFileDone(f);
    this.advance();
    this.sendAck();
  }

  /** Position moves to the next file that has not failed. */
  private advance(): void {
    let f = this.pos.fileIdx + 1;
    while (f < this.files.length && this.failed.has(f)) f++;
    this.keys.delete(this.pos.fileIdx); // the file is finished: drop its key material
    this.pos = { fileIdx: f, next: 0 };
  }

  private noteProgress(): void {
    if (++this.sinceAck >= P.transfer.ackEveryChunks) {
      this.sendAck();
      return;
    }
    this.ackTimer ??= this.o.clock.setTimeout(() => {
      this.ackTimer = undefined;
      if (!this.over && this.sinceAck > 0) this.sendAck();
    }, P.transfer.ackEveryMs);
  }

  private sendAck(): void {
    if (this.ackTimer !== undefined) this.o.clock.clearTimeout(this.ackTimer);
    this.ackTimer = undefined;
    this.sinceAck = 0;
    this.pipe.ctrl({ type: 'ack', fileIdx: this.pos.fileIdx, next: this.pos.next });
    if (this.pos.fileIdx >= this.files.length) this.finalSent = true;
    this.o.events.onProgress(this.written, this.manifest?.totalBytes ?? 0);
  }

  /** Rule 6: the final ack is ack{fileCount, 0}. */
  private maybeFinish(): void {
    if (!this.finalSent && this.pos.fileIdx >= this.files.length) this.sendAck();
  }

  /** openSink refused the file: skip it and carry on. */
  private refuse(f: number): void {
    this.failed.set(f, 'too_large_for_sink');
    this.pipe.ctrl({ type: 'fileFailed', fileIdx: f, reason: 'too_large_for_sink' });
    // Wire reason stays too_large_for_sink (the protocol has no other); locally say what really happened.
    this.o.events.onFileFailed(f, this.unplaceable.get(f) ?? 'too_large_for_sink');
    this.advance();
    this.sendAck();
  }

  private async onSenderFailed(k: number, reason: FileFailReason): Promise<void> {
    if (!this.accepted || (reason !== 'changed' && reason !== 'unreadable') || k >= this.files.length)
      throw new ProtocolError('bad_message');
    if (k < this.pos.fileIdx || this.failed.has(k)) return; // already passed, or a repeat
    this.failed.set(k, reason);
    this.o.events.onFileFailed(k, reason);
    if (k !== this.pos.fileIdx) return; // a later file: skipped when position reaches it
    try {
      await this.abortSink();
    } catch (e) {
      return this.writeFailed(k, e); // a sink that cannot drop written bytes (sinks.md 7)
    }
    this.advance();
    this.sendAck();
  }

  /** engine.md 4 rule 3: fileFailed{write_failed}, then cancel{error}; the session ends. */
  private async writeFailed(f: number, cause: unknown): Promise<void> {
    if (this.isOver()) return;
    this.over = true;
    const err =
      cause instanceof SinkError && cause.code === 'write_failed'
        ? cause
        : new SinkError('write_failed', cause instanceof SinkError ? cause.code : undefined);
    this.pipe.ctrl({ type: 'fileFailed', fileIdx: f, reason: 'write_failed' });
    this.pipe.ctrl({ type: 'cancel', reason: 'error' });
    if (!this.failed.has(f)) {
      this.failed.set(f, 'write_failed');
      this.o.events.onFileFailed(f, 'write_failed');
    }
    await this.abortSink().catch(() => undefined);
    this.o.events.onError(err);
    this.end();
  }

  private onDone(m: CtrlDone): void {
    if (this.finished) return; // a repeat after a reconnect
    if (!this.manifest || this.pos.fileIdx < this.files.length) throw new ProtocolError('premature_done');
    let digests: { fileIdx: number; blake3: Uint8Array }[] | undefined;
    if (this.accepted?.verify) {
      // Q11/Q-digest: exactly one digest for each file that was delivered, none for a failed one.
      const seen = new Set<number>();
      if (!m.digests || m.digests.length !== this.delivered.size) throw new ProtocolError('bad_message');
      digests = m.digests.map((d) => {
        if (!this.delivered.has(d.fileIdx) || seen.has(d.fileIdx)) throw new ProtocolError('bad_message');
        seen.add(d.fileIdx);
        return { fileIdx: d.fileIdx, blake3: b64uDecode(d.blake3) };
      });
    }
    this.finished = true;
    this.clearAckTimer();
    clearAeadKeyCache();
    if (digests) this.o.events.onDone(digests);
    else this.o.events.onDone();
  }

  // ---------- end of life ----------

  /** Methods, not field reads: state changes across awaits, which flow analysis cannot see. */
  private isOver(): boolean {
    return this.over || this.closing;
  }

  private stale(g: number): boolean {
    return this.over || this.closing || g !== this.pipe.gen;
  }

  private async abortSink(): Promise<void> {
    const s = this.sink;
    this.sink = undefined;
    if (s) await s.s.abort();
  }

  private clearAckTimer(): void {
    if (this.ackTimer !== undefined) this.o.clock.clearTimeout(this.ackTimer);
    this.ackTimer = undefined;
  }

  private end(): void {
    this.over = true;
    this.clearAckTimer();
    clearAeadKeyCache();
  }

  /** Stops at once, but aborts the sink behind the step in progress, which may still be opening or writing it. */
  private fatal(e: Error): void {
    if (this.over) return;
    this.over = true;
    this.pipe.ctrl({ type: 'cancel', reason: 'error' });
    this.end();
    this.o.events.onError(e);
    this.inbox = this.inbox.then(() => this.abortSink()).catch(() => undefined);
  }
}

const asError = (e: unknown): Error => (e instanceof Error ? e : new Error('engine error'));
