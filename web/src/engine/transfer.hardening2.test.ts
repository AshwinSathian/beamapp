// ENG-TRANSFER review round 2: reconnect repeats, flow-control bounds, digest gating, cancel, attach(ks).
// Peers are hand-written over the loopback so that each case drives exactly one engine.
import { describe, expect, it } from 'vitest';
import { openCtrl, sealCtrl, sealData } from './aead';
import { b64uEncode } from './bytes';
import type { ProtocolError } from './errors';
import { SinkError } from './errors';
import { deriveFileKey } from './kdf';
import type { CtrlMessage, ManifestEntry } from './messages';
import { P } from './params';
import { CTRL_ALLOWANCE, maxDigestFiles } from './pipe';
import { ReceiverEngine } from './receiver';
import { SenderEngine } from './sender';
import {
  FakeClock,
  MemoryFileSink,
  MemorySourceFile,
  channelPair,
  patternBytes,
  settle,
  type MemorySinkOptions,
} from './testing/loopback';
import { vectorKeySchedule } from './testing/vectors';

const CH = P.frame.chunkPlaintext;
const fileId = new Uint8Array(16).fill(7);
const idStr = b64uEncode(fileId);
const file = (i: number, path: string, size: number): ManifestEntry => ({
  i,
  kind: 'file',
  id: idStr,
  path,
  size,
});
const codeOf = (e: Error | undefined) => (e as ProtocolError | undefined)?.code;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type Ks = ReturnType<typeof vectorKeySchedule>;
type Pair = ReturnType<typeof channelPair>;

/** Messages the engine under test sends to the raw peer on `pair.a`, opened with `key` (direction `dir`). */
function collect(pair: Pair, ks: Ks, dir: 'ctrl/r2s' | 'ctrl/s2r') {
  const end = dir === 'ctrl/r2s' ? pair.a : pair.b; // the raw peer's end
  const out: { seq: bigint; msg: CtrlMessage }[] = [];
  end.onFrame((f) => {
    if (f[1] !== 2) return; // CTRL only
    void openCtrl(ks.keys[dir], dir === 'ctrl/r2s' ? 2 : 1, f, 0n).then((m) => out.push(m));
  });
  return out;
}

function dataFrame(ks: Ks, size: number, chunkIdx: number, epoch = 0, fileIdx = 0) {
  return deriveFileKey(ks.keys['data/s2r'], fileId).then((fileKey) =>
    sealData({
      fileKey,
      fileId,
      fileIdx,
      epoch,
      chunkIdx,
      fileSize: size,
      plaintext: new Uint8Array(Math.min(CH, size - chunkIdx * CH)),
    }),
  );
}

/** A receiver plus a raw sender end. */
async function rxHarness(
  o: { sink?: MemorySinkOptions; refuse?: 'sink' | 'none'; verify?: boolean | null } = {},
) {
  const ks = vectorKeySchedule();
  const pair = channelPair();
  const errors: Error[] = [];
  const done: unknown[] = [];
  const failed: [number, string][] = [];
  const fileDone: number[] = [];
  const sinks: MemoryFileSink[] = [];
  const rx = new ReceiverEngine({
    ks,
    clock: new FakeClock(),
    openSink: () =>
      o.refuse === 'sink'
        ? Promise.reject(new SinkError('too_large_for_sink'))
        : Promise.resolve((sinks[sinks.length] = new MemoryFileSink(o.sink))),
    events: {
      onManifest: () => o.verify !== null && rx.accept({ verify: o.verify === true }),
      onText() {},
      onProgress() {},
      onFileDone: (i) => fileDone.push(i),
      onFileFailed: (i, r) => failed.push([i, r]),
      onDone: (d) => done.push(d ?? 'none'),
      onError: (e) => errors.push(e),
    },
  });
  await rx.attach(pair.b);
  let seq = 0n;
  const sendOn = async (p: Pair, m: CtrlMessage) =>
    p.a.send(await sealCtrl(ks.keys['ctrl/s2r'], 1, seq++, m));
  const send = (m: CtrlMessage) => sendOn(pair, m);
  await send({ type: 'open', commit: b64uEncode(ks.keys.commit), proto: 1, build: 'x' });
  const open = { type: 'open', commit: b64uEncode(ks.keys.commit), proto: 1, build: 'x' } as const;
  return { ks, pair, rx, errors, done, failed, fileDone, sinks, send, sendOn, open };
}

describe('receiver', () => {
  it('repeats the final ack of a zero-file session after a reconnect', async () => {
    const h = await rxHarness();
    await h.send({ type: 'manifest', page: 0, pages: 1, entries: [] });
    const first = collect(h.pair, h.ks, 'ctrl/r2s');
    await settle(() => [first.length], 60);
    expect(first.some((m) => m.msg.type === 'ack')).toBe(true);

    const pair2 = channelPair();
    const second = collect(pair2, h.ks, 'ctrl/r2s');
    await h.rx.attach(pair2.b);
    await h.sendOn(pair2, h.open);
    await h.sendOn(pair2, { type: 'manifest', page: 0, pages: 1, entries: [] });
    await settle(() => [second.length], 60);
    expect(second.map((m) => m.msg).filter((m) => m.type === 'ack')).toEqual([
      { type: 'ack', fileIdx: 0, next: 0 },
    ]);
    expect(h.errors).toEqual([]);
  });

  it('closes the session when the sender queues far more than the window (engine.md 5)', async () => {
    const size = 2 * CH;
    const h = await rxHarness({ sink: { delay: () => new Promise(() => undefined) } }); // a stalled sink
    await h.send({ type: 'manifest', page: 0, pages: 1, entries: [file(0, 'a', size)] });
    const f = await dataFrame(h.ks, size, 0);
    h.pair.a.send(f.slice());
    await sleep(40); // chunk 0 is now stuck in the sink
    for (let i = 0; i < P.transfer.windowChunks + CTRL_ALLOWANCE + 50; i++) h.pair.a.send(f.slice());
    await settle(() => [h.errors.length], 100);
    expect(h.errors.map(codeOf)).toEqual(['bad_message']);
    expect(h.sinks[0]?.aborted).toBe(true);
  });

  it('a full window behind a slow sink is not an error', async () => {
    const size = 300 * CH;
    const h = await rxHarness({ sink: { delay: () => sleep(1) } });
    await h.send({ type: 'manifest', page: 0, pages: 1, entries: [file(0, 'a', size)] });
    for (let c = 0; c < P.transfer.windowChunks; c++) h.pair.a.send(await dataFrame(h.ks, size, c));
    await settle(() => [h.sinks[0]?.writes.length], 200);
    expect(h.errors).toEqual([]);
    expect(h.sinks[0]?.writes.length).toBe(P.transfer.windowChunks);
  });

  it('re-sends a refusal after a reconnect, before position', async () => {
    const h = await rxHarness({ refuse: 'sink' });
    await h.send({ type: 'manifest', page: 0, pages: 1, entries: [file(0, 'a', 1)] });
    h.pair.a.send(await dataFrame(h.ks, 1, 0));
    await settle(() => [h.failed.length], 80);
    expect(h.failed).toEqual([[0, 'too_large_for_sink']]);

    const pair2 = channelPair();
    const second = collect(pair2, h.ks, 'ctrl/r2s');
    await h.rx.attach(pair2.b);
    await h.sendOn(pair2, h.open);
    await h.sendOn(pair2, { type: 'resume', epoch: 1 });
    await settle(() => [second.length], 80);
    expect(second.map((m) => m.msg).filter((m) => m.type !== 'open')).toEqual([
      { type: 'fileFailed', fileIdx: 0, reason: 'too_large_for_sink' },
      { type: 'position', fileIdx: 1, next: 0 },
    ]);
    expect(h.failed).toEqual([[0, 'too_large_for_sink']]); // reported once locally
  });

  it('reports path_too_long locally and too_large_for_sink on the wire', async () => {
    const h = await rxHarness();
    const wire = collect(h.pair, h.ks, 'ctrl/r2s');
    const path = `${'a'.repeat(200)}/${'b'.repeat(100)}/c.txt`;
    await h.send({ type: 'manifest', page: 0, pages: 1, entries: [file(0, path, 1)] });
    h.pair.a.send(await dataFrame(h.ks, 1, 0));
    await settle(() => [h.failed.length, wire.length], 80);
    expect(h.failed).toEqual([[0, 'path_too_long']]);
    expect(wire.map((m) => m.msg).filter((m) => m.type === 'fileFailed')).toEqual([
      { type: 'fileFailed', fileIdx: 0, reason: 'too_large_for_sink' },
    ]);
    expect(h.sinks).toEqual([]);
  });

  it('cancel() does not wait behind queued frames and never reports a file done', async () => {
    const size = 3 * CH;
    const h = await rxHarness({ sink: { delay: () => sleep(40) } });
    await h.send({ type: 'manifest', page: 0, pages: 1, entries: [file(0, 'a', size)] });
    for (let c = 0; c < 3; c++) h.pair.a.send(await dataFrame(h.ks, size, c));
    await sleep(15); // chunk 0 is being written
    h.rx.cancel();
    await sleep(200);
    expect(h.sinks[0]?.writes.length).toBe(1);
    expect(h.sinks[0]?.aborted).toBe(true);
    expect(h.fileDone).toEqual([]);
  });

  it('cancel() during the final write does not fire onFileDone', async () => {
    const h = await rxHarness({ sink: { delay: () => sleep(40) } });
    await h.send({ type: 'manifest', page: 0, pages: 1, entries: [file(0, 'a', 1)] });
    h.pair.a.send(await dataFrame(h.ks, 1, 0));
    await sleep(15);
    h.rx.cancel();
    await sleep(120);
    expect(h.fileDone).toEqual([]);
    expect(h.sinks[0]?.closed).toBe(false);
  });

  it('accept({verify:true}) with more files than one done frame can carry throws RangeError', async () => {
    const h = await rxHarness({ verify: null });
    const n = maxDigestFiles + 1;
    const entries = Array.from({ length: n }, (_v, i) => ({
      i,
      kind: 'file' as const,
      id: b64uEncode(new Uint8Array(16).fill(i % 256, 0, 8).fill(Math.floor(i / 256), 8)),
      path: `f${i}`,
      size: 0,
    }));
    for (let p = 0; p * P.manifest.pageMaxEntries < n; p++)
      await h.send({
        type: 'manifest',
        page: p,
        pages: Math.ceil(n / P.manifest.pageMaxEntries),
        entries: entries.slice(p * P.manifest.pageMaxEntries, (p + 1) * P.manifest.pageMaxEntries),
      });
    await sleep(300);
    expect(h.errors).toEqual([]);
    expect(() => h.rx.accept({ verify: true })).toThrow(RangeError);
    expect(() => h.rx.accept({ verify: false })).not.toThrow();
  });

  describe('done digests', () => {
    const sendFile = async (h: Awaited<ReturnType<typeof rxHarness>>) => {
      await h.send({ type: 'manifest', page: 0, pages: 1, entries: [file(0, 'a', 0)] });
      h.pair.a.send(await dataFrame(h.ks, 0, 0));
    };
    const d = b64uEncode(new Uint8Array(32));

    it('verify: one digest for the delivered file is accepted', async () => {
      const h = await rxHarness({ verify: true });
      await sendFile(h);
      await h.send({ type: 'done', digests: [{ fileIdx: 0, blake3: d }] });
      await settle(() => [h.done.length, h.errors.length], 80);
      expect(h.errors).toEqual([]);
      expect(h.done).toHaveLength(1);
      expect(h.done[0]).toEqual([{ fileIdx: 0, blake3: new Uint8Array(32) }]);
    });

    it('verify: a done without digests is refused', async () => {
      const h = await rxHarness({ verify: true });
      await sendFile(h);
      await h.send({ type: 'done' });
      await settle(() => [h.errors.length], 80);
      expect(h.done).toEqual([]);
      expect(h.errors.map(codeOf)).toEqual(['bad_message']);
    });

    it('verify: an empty digest list for a delivered file is refused', async () => {
      const h = await rxHarness({ verify: true });
      await sendFile(h);
      await h.send({ type: 'done', digests: [] });
      await settle(() => [h.errors.length], 80);
      expect(h.errors.map(codeOf)).toEqual(['bad_message']);
    });

    it('without verify, digests are ignored', async () => {
      const h = await rxHarness({ verify: false });
      await sendFile(h);
      await h.send({ type: 'done', digests: [{ fileIdx: 0, blake3: d }] });
      await settle(() => [h.done.length], 80);
      expect(h.done).toEqual(['none']);
    });

    it('verify: a digest for a failed file is refused', async () => {
      const h = await rxHarness({ verify: true, refuse: 'sink' });
      await sendFile(h); // refused: file 0 failed
      await h.send({ type: 'done', digests: [{ fileIdx: 0, blake3: d }] });
      await settle(() => [h.errors.length], 80);
      expect(h.errors.map(codeOf)).toEqual(['bad_message']);
    });
  });

  it('attach with an unchanged key schedule does not restart control seq (no nonce reuse)', async () => {
    const h = await rxHarness();
    await h.send({ type: 'manifest', page: 0, pages: 1, entries: [file(0, 'a', 1)] });
    await sleep(40);
    const pair2 = channelPair();
    const second = collect(pair2, h.ks, 'ctrl/r2s');
    await h.rx.attach(pair2.b, vectorKeySchedule()); // same bytes, new arrays
    await settle(() => [second.length], 60);
    expect(second[0]?.msg.type).toBe('open');
    expect(second[0]?.seq).toBeGreaterThan(0n);
  });
});

// ---------- sender ----------

async function txHarness(o: { files?: number; chunks?: number } = {}) {
  const ks = vectorKeySchedule();
  const pair = channelPair();
  const errors: Error[] = [];
  const failed: [number, string][] = [];
  let done = false;
  const n = o.files ?? 2;
  const files = Array.from(
    { length: n },
    (_v, k) => new MemorySourceFile(k, patternBytes(o.chunks ? o.chunks * CH : 1, k + 1)),
  );
  const tx = new SenderEngine({
    ks,
    files,
    dirs: [],
    paths: files.map((_f, k) => `f${k}`),
    clock: new FakeClock(),
    events: {
      onProgress() {},
      onFileFailed: (i, r) => failed.push([i, r]),
      onDone: () => (done = true),
      onError: (e) => errors.push(e),
    },
  });
  const sent = collect(pair, ks, 'ctrl/s2r');
  await tx.attach(pair.a);
  let seq = 0n;
  const sendOn = async (p: Pair, m: CtrlMessage) =>
    p.b.send(await sealCtrl(ks.keys['ctrl/r2s'], 2, seq++, m));
  const send = (m: CtrlMessage) => sendOn(pair, m);
  const open = { type: 'open', commit: b64uEncode(ks.keys.commit), proto: 1, build: 'x' } as const;
  return { ks, pair, tx, errors, failed, isDone: () => done, sent, send, sendOn, open };
}

describe('sender', () => {
  it('closes the session when the receiver floods it with frames', async () => {
    const h = await txHarness();
    const junk = new Uint8Array(40);
    for (let i = 0; i < CTRL_ALLOWANCE + 20; i++) h.pair.b.send(junk.slice());
    await settle(() => [h.errors.length], 80);
    expect(h.errors.map(codeOf)).toEqual(['bad_message']);
    expect(h.tx.state).toBe('failed');
  });

  it('rejects an ack beyond the highest position sent', async () => {
    const h = await txHarness({ files: 1, chunks: 10 });
    await h.send(h.open);
    await h.send({ type: 'accept', window: 2, verify: false });
    await settle(() => [h.pair.deliveredLog.length], 80); // chunks 0 and 1 are out, 2 is not
    await h.send({ type: 'ack', fileIdx: 0, next: 9 });
    await settle(() => [h.errors.length], 80);
    expect(h.errors.map(codeOf)).toEqual(['bad_message']);
  });

  it('rejects accept{verify:true} when the digests cannot fit one done frame', async () => {
    const h = await txHarness({ files: maxDigestFiles + 1 });
    await h.send(h.open);
    await h.send({ type: 'accept', window: 256, verify: true });
    await settle(() => [h.errors.length], 80);
    expect(h.errors.map(codeOf)).toEqual(['bad_message']);
    expect(h.isDone()).toBe(false);
  });

  it('reports a receiver refusal that is re-sent after a reconnect, once', async () => {
    const h = await txHarness();
    await h.send(h.open);
    await h.send({ type: 'accept', window: 256, verify: false });
    await settle(() => [h.pair.deliveredLog.length], 80);

    const pair2 = channelPair();
    const sent2 = collect(pair2, h.ks, 'ctrl/s2r');
    await h.tx.attach(pair2.a);
    await h.sendOn(pair2, h.open);
    await settle(() => [sent2.length], 60);
    expect(sent2.map((m) => m.msg).find((m) => m.type === 'resume')).toEqual({ type: 'resume', epoch: 1 });
    await h.sendOn(pair2, { type: 'fileFailed', fileIdx: 0, reason: 'too_large_for_sink' });
    await h.sendOn(pair2, { type: 'fileFailed', fileIdx: 0, reason: 'too_large_for_sink' }); // a repeat
    await h.sendOn(pair2, { type: 'position', fileIdx: 1, next: 0 });
    await h.sendOn(pair2, { type: 'ack', fileIdx: 2, next: 0 });
    await settle(() => [h.failed.length, h.isDone()], 100);
    expect(h.errors).toEqual([]);
    expect(h.failed).toEqual([[0, 'too_large_for_sink']]);
    expect(h.isDone()).toBe(true);
  });

  it('rejects a new receiver failure for a file it already acked past', async () => {
    const h = await txHarness();
    await h.send(h.open);
    await h.send({ type: 'accept', window: 256, verify: false });
    await settle(() => [h.pair.deliveredLog.length], 80);
    await h.send({ type: 'ack', fileIdx: 1, next: 0 });
    await h.send({ type: 'fileFailed', fileIdx: 0, reason: 'write_failed' });
    await settle(() => [h.errors.length], 80);
    expect(h.errors.map(codeOf)).toEqual(['bad_message']);
  });

  it('attach with an unchanged key schedule still moves to a new epoch', async () => {
    const h = await txHarness();
    await h.send(h.open);
    await h.send({ type: 'accept', window: 256, verify: false });
    await settle(() => [h.pair.deliveredLog.length], 80);
    const pair2 = channelPair();
    const sent2 = collect(pair2, h.ks, 'ctrl/s2r');
    await h.tx.attach(pair2.a, vectorKeySchedule()); // same bytes, new arrays
    await settle(() => [sent2.length], 60);
    expect(sent2[0]?.seq).toBeGreaterThan(0n);
    expect(sent2.map((m) => m.msg).find((m) => m.type === 'resume')).toEqual({ type: 'resume', epoch: 1 });
  });
});
