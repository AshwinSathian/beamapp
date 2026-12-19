// ENG-TRANSFER: notes from docs/open-questions.md (Q11, Q13, Q16 to Q19) and engine.md 4 edge cases that the
// contract tests do not reach. Hostile peers are driven with sealCtrl over the loopback.
import { describe, expect, it } from 'vitest';
import { openCtrl, sealCtrl } from './aead';
import { b64uEncode } from './bytes';
import { ProtocolError } from './errors';
import { ReceiverEngine } from './receiver';
import { SenderEngine } from './sender';
import type { CtrlMessage, ManifestEntry } from './messages';
import {
  FakeClock,
  MemoryFileSink,
  MemorySourceFile,
  channelPair,
  patternBytes,
  settle,
} from './testing/loopback';
import { runTransfer } from './testing/transfer';
import { vectorKeySchedule } from './testing/vectors';

const id = b64uEncode(new Uint8Array(16).fill(7));
const file = (i: number, path: string, size: number): ManifestEntry => ({ i, kind: 'file', id, path, size });

/** A receiver plus a raw sender end that speaks the protocol by hand. */
async function hostile(accept: boolean | 'verify' = true) {
  const ks = vectorKeySchedule(); // fresh arrays per test: the debug nonce guard keys on array identity
  const pair = channelPair();
  const errors: Error[] = [];
  const opened: string[] = [];
  const done: unknown[] = [];
  const sinks: MemoryFileSink[] = [];
  const rx = new ReceiverEngine({
    ks,
    clock: new FakeClock(),
    openSink: (_f, path) => {
      opened.push(path.join('/'));
      return Promise.resolve((sinks[sinks.length] = new MemoryFileSink()));
    },
    events: {
      onManifest: () => accept && rx.accept({ verify: accept === 'verify' }),
      onText() {},
      onProgress() {},
      onFileDone() {},
      onFileFailed() {},
      onDone: (d) => done.push(d ?? 'none'),
      onError: (e) => errors.push(e),
    },
  });
  await rx.attach(pair.b);
  let seq = 0n;
  const send = async (m: CtrlMessage) => pair.a.send(await sealCtrl(ks.keys['ctrl/s2r'], 1, seq++, m));
  await send({ type: 'open', commit: b64uEncode(ks.keys.commit), proto: 1, build: 'x' });
  return { pair, rx, errors, opened, done, send, sinks, ks };
}

const codeOf = (e: Error | undefined) => (e as ProtocolError | undefined)?.code;

describe('receiver rejects hostile manifests and sessions', () => {
  it('runs the path sanitiser before openSink: ".." never reaches a sink (Q18)', async () => {
    const h = await hostile();
    await h.send({ type: 'manifest', page: 0, pages: 1, entries: [file(0, '../evil', 3)] });
    await settle(() => [h.errors.length], 100);
    // sinks.md 5 (owner change, audit E3): the file fails alone instead of ending the session;
    // transfer.badpath.test.ts covers the rest of the transfer.
    expect(h.errors.map(codeOf)).toEqual([]);
    expect(h.opened).toEqual([]);
  });

  it('rejects a manifest page whose plaintext exceeds pageMaxBytes even when it rebuilds smaller (Q16)', async () => {
    const h = await hostile();
    const pad = ' '.repeat(50_000); // survives parse, is dropped by the rebuild
    const raw = {
      type: 'manifest',
      page: 0,
      pages: 1,
      entries: [file(0, 'a', 1)],
      pad,
    } as unknown as CtrlMessage;
    await h.send(raw);
    await settle(() => [h.errors.length], 100);
    expect(h.errors.map(codeOf)).toEqual(['bad_manifest']);
  });

  it('a done before the data is complete is a protocol error and never onDone', async () => {
    const h = await hostile();
    await h.send({ type: 'manifest', page: 0, pages: 1, entries: [file(0, 'a', 1)] });
    await h.send({ type: 'done' });
    await settle(() => [h.errors.length], 100);
    expect(h.done).toEqual([]);
    expect(h.errors.map(codeOf)).toEqual(['premature_done']);
  });

  it.each([
    ['a duplicate fileIdx', [0, 0]],
    ['an out-of-range fileIdx', [1]],
    ['more digests than files', [0, 1]],
  ])('done.digests with %s is refused', async (_n, idxs) => {
    const h = await hostile('verify');
    await h.send({ type: 'manifest', page: 0, pages: 1, entries: [file(0, 'a', 0)] });
    const { sealData } = await import('./aead');
    const { deriveFileKey } = await import('./kdf');
    const fileId = new Uint8Array(16).fill(7);
    const fileKey = await deriveFileKey(h.ks.keys['data/s2r'], fileId);
    h.pair.a.send(
      await sealData({
        fileKey,
        fileId,
        fileIdx: 0,
        epoch: 0,
        chunkIdx: 0,
        fileSize: 0,
        plaintext: new Uint8Array(0),
      }),
    );
    const d = b64uEncode(new Uint8Array(32));
    await h.send({ type: 'done', digests: idxs.map((fileIdx) => ({ fileIdx, blake3: d })) });
    await settle(() => [h.errors.length, h.done.length], 100);
    expect(h.done).toEqual([]);
    expect(h.errors.map(codeOf)).toEqual(['bad_message']);
  });

  it('frames before open are refused', async () => {
    const ks = vectorKeySchedule();
    const pair = channelPair();
    const errors: Error[] = [];
    const rx = new ReceiverEngine({
      ks,
      clock: new FakeClock(),
      openSink: () => Promise.reject(new Error('unused')),
      events: { ...noEvents(), onError: (e) => errors.push(e) },
    });
    await rx.attach(pair.b);
    pair.a.send(await sealCtrl(ks.keys['ctrl/s2r'], 1, 0n, { type: 'text', body: 'hi' }));
    await settle(() => [errors.length], 100);
    expect(errors.map(codeOf)).toEqual(['bad_state']);
  });

  it('a wrong commitment closes the session with commit_mismatch', async () => {
    const ks = vectorKeySchedule();
    const pair = channelPair();
    const errors: Error[] = [];
    const rx = new ReceiverEngine({
      ks,
      clock: new FakeClock(),
      openSink: () => Promise.reject(new Error('unused')),
      events: { ...noEvents(), onError: (e) => errors.push(e) },
    });
    await rx.attach(pair.b);
    const bad = new Uint8Array(32).fill(1);
    pair.a.send(
      await sealCtrl(ks.keys['ctrl/s2r'], 1, 0n, {
        type: 'open',
        commit: b64uEncode(bad),
        proto: 1,
        build: 'x',
      }),
    );
    await settle(() => [errors.length], 100);
    expect(errors.map(codeOf)).toEqual(['commit_mismatch']);
  });

  it('a replayed control frame is rejected', async () => {
    const h = await hostile();
    const { ks } = h;
    const frame = await sealCtrl(ks.keys['ctrl/s2r'], 1, 5n, { type: 'text', body: 'x' });
    h.pair.a.send(frame);
    h.pair.a.send(frame);
    await settle(() => [h.errors.length], 100);
    expect(h.errors.map(codeOf)).toEqual(['replay']);
  });

  it('data before accept is refused', async () => {
    const h = await hostile(false);
    await h.send({ type: 'manifest', page: 0, pages: 1, entries: [file(0, 'a', 1)] });
    const { ks } = h;
    const { sealData } = await import('./aead');
    const { deriveFileKey } = await import('./kdf');
    const fileId = new Uint8Array(16).fill(7);
    const fileKey = await deriveFileKey(ks.keys['data/s2r'], fileId);
    h.pair.a.send(
      await sealData({
        fileKey,
        fileId,
        fileIdx: 0,
        epoch: 0,
        chunkIdx: 0,
        fileSize: 1,
        plaintext: new Uint8Array(1),
      }),
    );
    await settle(() => [h.errors.length], 100);
    expect(h.errors.map(codeOf)).toEqual(['bad_state']);
    expect(h.opened).toEqual([]);
  });
});

describe('sender', () => {
  it('omits a negative mtime from the manifest (Q11)', async () => {
    const r = await runTransfer({ files: [patternBytes(3, 1)], sourceOpts: [{ lastModified: -5 }] });
    expect(r.receiverDone).toBe(true);
    const e = r.manifest?.entries[0];
    expect(e && 'mtime' in e).toBe(false);
  });

  it('rejects an over-long path before paginate (Q17)', () => {
    const ks = vectorKeySchedule();
    const src = new MemorySourceFile(0, patternBytes(1, 1));
    expect(
      () =>
        new SenderEngine({
          ks,
          files: [src],
          dirs: [],
          paths: ['a'.repeat(300)],
          clock: new FakeClock(),
          events: { onProgress() {}, onFileFailed() {}, onDone() {}, onError() {} },
        }),
    ).toThrow(ProtocolError);
  });

  it('builds messages with "type" first and fields in protocol.md order (Q11)', async () => {
    const r = await runTransfer({ files: [patternBytes(3, 1)], text: 't', verify: true });
    const ks = vectorKeySchedule();
    const seen = new Map<string, string[]>();
    for (const p of r.pairs)
      for (const x of p.sentLog.filter((l) => l.from === 'a')) {
        if (x.frame[1] !== 2) continue;
        const { msg } = await openCtrl(ks.keys['ctrl/s2r'], 1, x.frame, 0n);
        seen.set(msg.type, Object.keys(msg));
      }
    expect(seen.get('open')).toEqual(['type', 'commit', 'proto', 'build']);
    expect(seen.get('manifest')).toEqual(['type', 'page', 'pages', 'entries']);
    expect(seen.get('text')).toEqual(['type', 'body']);
    expect(seen.get('done')).toEqual(['type', 'digests']);
  });
});

function noEvents() {
  return {
    onManifest() {},
    onText() {},
    onProgress() {},
    onFileDone() {},
    onFileFailed() {},
    onDone() {},
    onError() {},
  };
}
