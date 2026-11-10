// Contract tests for blob.ts (SINK-BLOB). Rules: sinks.md 4 and the blob.ts header.
import { describe, expect, it } from 'vitest';
import { BlobSink, triggerDownload } from './blob';
import { P } from '../engine/params';
import { FakeClock } from '../engine/testing/loopback';

describe('BlobSink', () => {
  it('refuses a file over the cap at construction (before accept)', () => {
    const dl = () => undefined;
    expect(
      () => new BlobSink({ filename: 'a', size: P.sink.blobMaxBytesIOS + 1, ios: true, download: dl }),
    ).toThrow(expect.objectContaining({ code: 'too_large_for_browser' }));
    expect(
      () => new BlobSink({ filename: 'a', size: P.sink.blobMaxBytesDesktop + 1, ios: false, download: dl }),
    ).toThrow(expect.objectContaining({ code: 'too_large_for_browser' }));
    expect(
      () => new BlobSink({ filename: 'a', size: P.sink.blobMaxBytesIOS, ios: true, download: dl }),
    ).not.toThrow();
  });

  it('close downloads one blob with the exact bytes', async () => {
    const got: [Blob, string][] = [];
    const s = new BlobSink({ filename: 'x.bin', size: 5, ios: false, download: (b, n) => got.push([b, n]) });
    await s.write(0, new Uint8Array([1, 2]));
    await s.write(2, new Uint8Array([3, 4, 5]));
    await s.close();
    expect(got).toHaveLength(1);
    expect(got[0]![1]).toBe('x.bin');
    expect(got[0]![0].type).toBe('application/octet-stream');
    expect(Array.from(new Uint8Array(await got[0]![0].arrayBuffer()))).toEqual([1, 2, 3, 4, 5]);
  });

  it('a written buffer mutated later does not change the download', async () => {
    const got: Blob[] = [];
    const s = new BlobSink({ filename: 'x', size: 2, ios: false, download: (b) => got.push(b) });
    const buf = new Uint8Array([7, 8]);
    await s.write(0, buf);
    buf.fill(0);
    await s.close();
    expect(Array.from(new Uint8Array(await got[0]!.arrayBuffer()))).toEqual([7, 8]);
  });

  it('non-contiguous offset -> bad_offset; size mismatch at close -> size_mismatch', async () => {
    const s = new BlobSink({ filename: 'x', size: 3, ios: false, download: () => undefined });
    await expect(s.write(1, new Uint8Array(1))).rejects.toMatchObject({ code: 'bad_offset' });
    await s.write(0, new Uint8Array(2));
    await expect(s.close()).rejects.toMatchObject({ code: 'size_mismatch' });
  });

  it('abort never downloads', async () => {
    let n = 0;
    const s = new BlobSink({ filename: 'x', size: 1, ios: false, download: () => n++ });
    await s.write(0, new Uint8Array(1));
    await s.abort();
    expect(n).toBe(0);
  });
});

describe('triggerDownload', () => {
  it('clicks an anchor with download=filename and revokes the URL after 60 s', () => {
    const clock = new FakeClock();
    const revoked: string[] = [];
    const clicked: { href: string; download: string }[] = [];
    const g = globalThis as unknown as Record<string, unknown>;
    const saved = { document: g.document, URL: g.URL };
    g.document = {
      createElement: () => {
        const a = {
          href: '',
          download: '',
          click: () => clicked.push({ href: a.href, download: a.download }),
        };
        return a;
      },
    };
    g.URL = { createObjectURL: () => 'blob:x', revokeObjectURL: (u: string) => revoked.push(u) };
    try {
      triggerDownload(new Blob([]), 'f.txt', clock);
      expect(clicked).toEqual([{ href: 'blob:x', download: 'f.txt' }]);
      clock.advance(59_999);
      expect(revoked).toEqual([]);
      clock.advance(1);
      expect(revoked).toEqual(['blob:x']);
    } finally {
      g.document = saved.document;
      g.URL = saved.URL;
    }
  });
});
