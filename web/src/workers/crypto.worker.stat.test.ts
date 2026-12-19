// FIX-STAT (audit E2): where a browser reads a picked file from disk at read time (Firefox), the stat before the
// final chunk re-reads it, so bytes that changed after they were sent are reported and never complete as a mix.
import { describe, expect, it } from 'vitest';
import { FileSource } from './crypto.worker';
import { P } from '../engine/params';

const CH = P.frame.chunkPlaintext;

/** A File whose bytes can change under it, as Firefox's does. */
function liveFile(size: number) {
  const bytes = new Uint8Array(size).map((_, i) => i % 251);
  const f = {
    size,
    lastModified: 1_700_000_000_000,
    slice: (a: number, b: number) => ({ arrayBuffer: () => Promise.resolve(bytes.slice(a, b).buffer) }),
  };
  return { bytes, file: f as unknown as File };
}
async function readAll(src: FileSource, order = [...Array(Math.ceil(src.size / CH)).keys()]) {
  for (const c of order) await src.read(c * CH, Math.min(CH, src.size - c * CH));
}
const size = 3 * CH + 100;

describe('FileSource recheck', () => {
  it('an unchanged file stats the same', async () => {
    const { file } = liveFile(size);
    const src = new FileSource(0, file, true);
    await readAll(src);
    expect(await src.stat()).toEqual({ size, lastModified: file.lastModified });
  });

  it('a byte changed after it was sent makes the final stat differ', async () => {
    const { bytes, file } = liveFile(size);
    const src = new FileSource(0, file, true);
    await readAll(src, [0, 1]);
    bytes[10] = 255 - (bytes[10] as number); // already sent
    await readAll(src, [2, 3]);
    expect((await src.stat()).lastModified).not.toBe(file.lastModified);
  });

  it('a change only in bytes not yet read leaves one consistent version: nothing to report', async () => {
    const { bytes, file } = liveFile(size);
    const src = new FileSource(0, file, true);
    await readAll(src, [0, 1]);
    bytes[size - 1] = 255 - (bytes[size - 1] as number);
    await readAll(src, [2, 3]);
    expect((await src.stat()).lastModified).toBe(file.lastModified);
  });

  it('a change made while a finished file resumes is reported on the re-sent tail', async () => {
    const { bytes, file } = liveFile(size);
    const src = new FileSource(0, file, true);
    await readAll(src);
    expect((await src.stat()).lastModified).toBe(file.lastModified); // the first final stat passed
    bytes[2 * CH + 5] = 255 - (bytes[2 * CH + 5] as number); // edited during the reconnect
    await readAll(src, [2, 3]); // the receiver's position rewinds to chunk 2
    expect((await src.stat()).lastModified).not.toBe(file.lastModified);
  });

  it('a resume re-read of earlier chunks is not hashed twice', async () => {
    const { file } = liveFile(size);
    const src = new FileSource(0, file, true);
    await readAll(src, [0, 1, 2, 0, 1, 2, 3]);
    expect((await src.stat()).lastModified).toBe(file.lastModified);
  });

  it('only the stat after the last byte rechecks, and only once', async () => {
    const { bytes, file } = liveFile(size);
    const src = new FileSource(0, file, true);
    await readAll(src, [0, 1]);
    bytes[0] = 255 - (bytes[0] as number);
    expect((await src.stat()).lastModified).toBe(file.lastModified); // a periodic recheck: snapshot only
    await readAll(src, [2, 3]);
    expect((await src.stat()).lastModified).not.toBe(file.lastModified);
  });

  it('a file that shrank since it was sent is changed', async () => {
    const { file } = liveFile(size);
    const src = new FileSource(0, file, true);
    await readAll(src);
    (file as unknown as { slice: unknown }).slice = (a: number, b: number) => ({
      arrayBuffer: () => Promise.resolve(new Uint8Array(Math.max(0, Math.min(b, size - 5) - a)).buffer),
    });
    expect((await src.stat()).lastModified).not.toBe(file.lastModified);
  });

  it('without recheck (browsers that refuse a changed read) stat is the snapshot', async () => {
    const { bytes, file } = liveFile(size);
    const src = new FileSource(0, file, false);
    await readAll(src, [0]);
    bytes[0] = 255 - (bytes[0] as number);
    await readAll(src, [1, 2, 3]);
    expect(await src.stat()).toEqual({ size, lastModified: file.lastModified });
  });
});
