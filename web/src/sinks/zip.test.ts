// Contract tests for zip.ts (SINK-ZIP). Rules: sinks.md 3 (sw-zip) and the zip.ts header.
import { describe, expect, it } from 'vitest';
import { ZipSink, needsZip64Warning, zipFilename } from './zip';
import { MemoryFileSink } from '../engine/testing/loopback';
import { P } from '../engine/params';

/** Central-directory names and stored contents of a store-only zip (enough for these tests). */
function readZip(buf: Uint8Array): { names: string[]; contents: Map<string, Uint8Array> } {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const names: string[] = [];
  const contents = new Map<string, Uint8Array>();
  for (let i = 0; i + 4 <= buf.length; i++) {
    if (dv.getUint32(i, true) !== 0x02014b50) continue; // central directory file header
    const nameLen = dv.getUint16(i + 28, true);
    const extraLen = dv.getUint16(i + 30, true);
    const commentLen = dv.getUint16(i + 32, true);
    let size = dv.getUint32(i + 20, true);
    let local = dv.getUint32(i + 42, true);
    const name = new TextDecoder().decode(buf.subarray(i + 46, i + 46 + nameLen));
    // zip64 extra field (0x0001) may carry sizes/offset
    let e = i + 46 + nameLen;
    const end = e + extraLen;
    while (e + 4 <= end) {
      const id = dv.getUint16(e, true);
      const len = dv.getUint16(e + 2, true);
      if (id === 0x0001) {
        let p = e + 4;
        if (size === 0xffffffff) {
          p += 8; // uncompressed
          size = Number(dv.getBigUint64(p, true));
          p += 8;
        }
        if (local === 0xffffffff) local = Number(dv.getBigUint64(p, true));
      }
      e += 4 + len;
    }
    names.push(name);
    const lNameLen = dv.getUint16(local + 26, true);
    const lExtraLen = dv.getUint16(local + 28, true);
    const data = local + 30 + lNameLen + lExtraLen;
    contents.set(name, buf.slice(data, data + size));
    i += 45 + nameLen + extraLen + commentLen;
  }
  return { names, contents };
}

describe('zipFilename', () => {
  it('BeamApp yyyy-mm-dd hh.mm.zip in local time, zero-padded', () => {
    expect(zipFilename(new Date(2026, 0, 5, 7, 3))).toBe('BeamApp 2026-01-05 07.03.zip');
    expect(zipFilename(new Date(2026, 10, 10, 23, 59))).toBe('BeamApp 2026-11-10 23.59.zip');
  });
});

describe('needsZip64Warning', () => {
  it('strictly above sink.zip64WarnBytes', () => {
    expect(needsZip64Warning(P.sink.zip64WarnBytes)).toBe(false);
    expect(needsZip64Warning(P.sink.zip64WarnBytes + 1)).toBe(true);
  });
});

describe('ZipSink', () => {
  it('writes files in order, keeps empty folders, exact bytes, contiguous output', async () => {
    const out = new MemoryFileSink();
    const z = ZipSink.create({ out, now: new Date(2026, 10, 10, 12, 0) });
    const a = z.openEntry(['docs', 'a.txt'], Date.UTC(2026, 0, 1));
    await a.write(0, new TextEncoder().encode('hello '));
    await a.write(6, new TextEncoder().encode('world'));
    await a.close();
    z.addDir(['docs', 'empty']);
    const b = z.openEntry(['b.bin']);
    await b.write(0, new Uint8Array([0, 1, 2, 255]));
    await b.close();
    await z.finish();

    expect(out.violations).toEqual([]);
    expect(out.closed).toBe(true);
    const { names, contents } = readZip(out.bytes());
    expect(names).toEqual(['docs/a.txt', 'docs/empty/', 'b.bin']);
    expect(new TextDecoder().decode(contents.get('docs/a.txt'))).toBe('hello world');
    expect(Array.from(contents.get('b.bin')!)).toEqual([0, 1, 2, 255]);
  });

  it('an empty file is a valid entry', async () => {
    const out = new MemoryFileSink();
    const z = ZipSink.create({ out, now: new Date() });
    await z.openEntry(['empty.txt']).close();
    await z.finish();
    expect(readZip(out.bytes()).names).toEqual(['empty.txt']);
  });

  it('abort aborts the output and never closes it', async () => {
    const out = new MemoryFileSink();
    const z = ZipSink.create({ out, now: new Date() });
    const a = z.openEntry(['a']);
    await a.write(0, new Uint8Array([1]));
    await z.abort();
    expect(out.aborted).toBe(true);
    expect(out.closed).toBe(false);
  });

  it('aborting an entry after bytes aborts the archive and rejects with write_failed', async () => {
    const out = new MemoryFileSink();
    const z = ZipSink.create({ out, now: new Date() });
    const a = z.openEntry(['a']);
    await a.write(0, new Uint8Array([1]));
    await expect(a.abort()).rejects.toMatchObject({ code: 'write_failed' });
    expect(out.aborted).toBe(true);
    await expect(z.finish()).rejects.toMatchObject({ code: 'write_failed' });
  });

  it('aborting an entry before any byte drops it and the archive continues', async () => {
    const out = new MemoryFileSink();
    const z = ZipSink.create({ out, now: new Date() });
    const a = z.openEntry(['changed.txt']);
    await expect(a.abort()).resolves.toBeUndefined();
    const b = z.openEntry(['kept.bin']);
    await b.write(0, new Uint8Array([4, 5]));
    await b.close();
    await z.finish();
    expect(out.aborted).toBe(false);
    expect(out.closed).toBe(true);
    const { names, contents } = readZip(out.bytes());
    expect(names).toEqual(['kept.bin']);
    expect(Array.from(contents.get('kept.bin')!)).toEqual([4, 5]);
  });
});
