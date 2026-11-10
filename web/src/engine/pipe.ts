// Shared plumbing for SenderEngine and ReceiverEngine: one ordered output pipeline per engine, the `open`
// message and its commitment check (crypto.md 8), and position comparison.
import { sealCtrl, type DirTag } from './aead';
import { b64uDecode, b64uEncode, ctEqual } from './bytes';
import { ProtocolError } from './errors';
import type { KeySchedule } from './handshake';
import type { Channel } from './io';
import type { CtrlMessage, CtrlOpen } from './messages';
import { P } from './params';

/** `open.build`: a fixed engine label. The app's own build string travels in the signalling hello. */
export const ENGINE_BUILD = 'beam-engine';

/**
 * Control frames that may sit in an inbox besides the data window (engine.md 5): open, text, resume, done, a few
 * fileFailed, and one page per `pageMaxEntries` entries. A peer that queues more than this is not following the
 * protocol; the engine closes the session instead of buffering without bound.
 */
const CTRL_SLACK = 8;
export const CTRL_ALLOWANCE = Math.ceil(P.manifest.maxEntries / P.manifest.pageMaxEntries) + CTRL_SLACK;

/**
 * Most files whose digests fit the single `done` control frame (engine.md 3 rule 4, Q-digest): frame budget minus
 * the empty message, divided by the worst-case entry (a comma, the widest fileIdx and a 32 byte b64u digest).
 */
const BLAKE3_B64U_LEN = Math.ceil((32 * 4) / 3);
const DIGEST_ENTRY =
  1 + JSON.stringify({ fileIdx: P.manifest.maxEntries - 1, blake3: 'A'.repeat(BLAKE3_B64U_LEN) }).length;
const DONE_EMPTY = JSON.stringify({ type: 'done', digests: [] }).length;
export const maxDigestFiles = Math.floor((P.frame.ctrlMaxPlaintext - DONE_EMPTY) / DIGEST_ENTRY);

/** True when position (f1, c1) is strictly before (f2, c2). */
export const before = (f1: number, c1: number, f2: number, c2: number): boolean =>
  f1 < f2 || (f1 === f2 && c1 < c2);

export function openMsg(ks: KeySchedule): CtrlOpen {
  return { type: 'open', commit: b64uEncode(ks.keys.commit), proto: P.protocol.version, build: ENGINE_BUILD };
}

/** crypto.md 8: compare with ctEqual before acting on any other frame. */
export function checkOpen(ks: KeySchedule, m: CtrlOpen): void {
  if (!ctEqual(b64uDecode(m.commit), ks.keys.commit)) throw new ProtocolError('commit_mismatch');
  if (m.proto !== P.protocol.version) throw new ProtocolError('bad_version');
}

const noop = (): void => undefined;

/**
 * Frames are sealed concurrently but reach the channel strictly in the order they were queued, so control
 * sequence numbers (assigned at queue time) and the order of control and data frames both hold on the wire.
 * Frames queued under an older channel generation are dropped: the peer resumes from its own position.
 * A `send` that throws means the connection is gone: stop and wait for the next attach (engine.md 2).
 */
export class Pipe {
  ch: Channel | undefined;
  gen = 0;
  dead = false;
  private seq = 0n;
  private tail: Promise<void> = Promise.resolve();

  constructor(
    private readonly dirTag: DirTag,
    private readonly key: () => Uint8Array,
    private readonly onError: (e: Error) => void,
  ) {}

  /** newKeys: control sequence numbers restart at 0 under a new key schedule (engine.md 6). */
  attach(ch: Channel, newKeys: boolean): number {
    if (newKeys) this.seq = 0n;
    this.ch = ch;
    this.dead = false;
    return ++this.gen;
  }

  ctrl(msg: CtrlMessage): void {
    const seq = this.seq++;
    void this.emit(sealCtrl(this.key(), this.dirTag, seq, msg), this.gen);
  }

  /** Resolves once the frame was sent or dropped; never rejects (seal failures go to onError). */
  emit(sealed: Promise<Uint8Array>, gen: number): Promise<void> {
    sealed.catch(noop); // handled below, once its turn comes; avoids an early unhandled rejection
    const sent = this.tail
      .then(async () => {
        const frame = await sealed;
        if (gen !== this.gen || this.dead || !this.ch) return;
        try {
          this.ch.send(frame);
        } catch {
          this.dead = true;
        }
      })
      .catch((e: unknown) => {
        this.onError(e instanceof Error ? e : new Error('seal failed'));
      });
    this.tail = sent;
    return sent;
  }

  flushed(): Promise<void> {
    return this.tail;
  }
}
