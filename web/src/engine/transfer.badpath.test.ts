// FIX-BADPATH-RX (audit E3, sinks.md 5): a file whose path the sanitiser refuses (rule 1: '..', '\', a drive,
// an empty segment; rule 4: a parent that is a file) fails alone. The rest of the transfer still arrives, and the
// refused path never reaches a sink.
import { describe, expect, it } from 'vitest';
import { openCtrl, sealCtrl, sealData } from './aead';
import { b64uEncode } from './bytes';
import { deriveFileKey } from './kdf';
import type { CtrlMessage, ManifestEntry } from './messages';
import { ReceiverEngine } from './receiver';
import { FakeClock, MemoryFileSink, channelPair, settle } from './testing/loopback';
import { vectorKeySchedule } from './testing/vectors';

const ids = [1, 2, 3].map((n) => new Uint8Array(16).fill(n));
const file = (i: number, path: string, size: number): ManifestEntry => ({
  i,
  kind: 'file',
  id: b64uEncode(ids[i] as Uint8Array),
  path,
  size,
});

async function harness() {
  const ks = vectorKeySchedule();
  const pair = channelPair();
  const errors: Error[] = [];
  const failed: [number, string][] = [];
  const fileDone: number[] = [];
  const opened: string[] = [];
  const wire: CtrlMessage[] = [];
  let chain = Promise.resolve();
  pair.a.onFrame((f) => {
    if (f[1] !== 2) return;
    chain = chain.then(() => openCtrl(ks.keys['ctrl/r2s'], 2, f, 0n)).then((m) => void wire.push(m.msg));
  });
  const rx = new ReceiverEngine({
    ks,
    clock: new FakeClock(),
    openSink: (_f, path) => {
      opened.push(path.join('/'));
      return Promise.resolve(new MemoryFileSink());
    },
    events: {
      onManifest: () => rx.accept({ verify: false }),
      onText() {},
      onProgress() {},
      onFileDone: (i) => fileDone.push(i),
      onFileFailed: (i, r) => failed.push([i, r]),
      onDone() {},
      onError: (e) => errors.push(e),
    },
  });
  await rx.attach(pair.b);
  let seq = 0n;
  const send = async (m: CtrlMessage) => pair.a.send(await sealCtrl(ks.keys['ctrl/s2r'], 1, seq++, m));
  await send({ type: 'open', commit: b64uEncode(ks.keys.commit), proto: 1, build: 'x' });
  const data = async (fileIdx: number, size: number) => {
    const fileId = ids[fileIdx] as Uint8Array;
    const fileKey = await deriveFileKey(ks.keys['data/s2r'], fileId);
    const frame = await sealData({
      fileKey,
      fileId,
      fileIdx,
      epoch: 0,
      chunkIdx: 0,
      fileSize: size,
      plaintext: new Uint8Array(size).fill(fileIdx + 1),
    });
    pair.a.send(frame);
  };
  return { send, data, errors, failed, fileDone, opened, wire };
}

describe('receiver: a refused path fails only its file', () => {
  it.each([
    ['../evil', 'dot-dot'],
    ['a\\b.txt', 'backslash'],
    ['C:/x.txt', 'drive'],
    ['a//b.txt', 'empty segment'],
  ])('%s (%s): the other files arrive, no sink sees it', async (bad) => {
    const h = await harness();
    await h.send({
      type: 'manifest',
      page: 0,
      pages: 1,
      entries: [file(0, 'first.txt', 3), file(1, bad, 3), file(2, 'last.txt', 3)],
    });
    await h.data(0, 3);
    // Like any refused sink, the refusal comes with the file's first chunk (engine.md 4): fileFailed goes back
    // on the wire and the sender moves on to file 2.
    await h.data(1, 3);
    await settle(() => [h.fileDone.length, h.failed.length], 80);
    await h.data(2, 3);
    await settle(() => [h.fileDone.length, h.failed.length, h.wire.length], 80);
    expect(h.errors).toEqual([]);
    expect(h.opened).toEqual(['first.txt', 'last.txt']);
    expect(h.fileDone).toEqual([0, 2]);
    expect(h.failed).toEqual([[1, 'bad_path']]);
    expect(h.wire.filter((m) => m.type === 'fileFailed')).toEqual([
      { type: 'fileFailed', fileIdx: 1, reason: 'too_large_for_sink' },
    ]);
  });

  it('a file under a path that is itself a file (rule 4) fails alone', async () => {
    const h = await harness();
    await h.send({
      type: 'manifest',
      page: 0,
      pages: 1,
      entries: [file(0, 'X', 3), file(1, 'X/a', 3)],
    });
    await h.data(0, 3);
    await h.data(1, 3);
    await settle(() => [h.fileDone.length, h.failed.length], 80);
    expect(h.errors).toEqual([]);
    expect(h.opened).toEqual(['X']);
    expect(h.failed).toEqual([[1, 'bad_path']]);
  });

  it('a directory with a refused path still rejects the manifest', async () => {
    const h = await harness();
    await h.send({
      type: 'manifest',
      page: 0,
      pages: 1,
      entries: [{ i: 0, kind: 'dir', path: '../d' }],
    });
    await settle(() => [h.errors.length], 80);
    expect(h.errors.map((e) => (e as { code?: string }).code)).toEqual(['bad_path']);
  });
});
