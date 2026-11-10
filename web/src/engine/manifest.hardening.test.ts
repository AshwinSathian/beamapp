// ENG-MANIFEST hardening: ordering, id, size, atomicity, byte cap.
import { describe, expect, it } from 'vitest';
import { ManifestAssembler, paginate } from './manifest';
import type { CtrlManifest, ManifestEntry } from './messages';
import { P } from './params';

const id = Buffer.alloc(16, 7).toString('base64url');
const f = (i: number, path = `f${i}`, size = 1): ManifestEntry => ({ i, kind: 'file', id, path, size });
const d = (i: number, path = `d${i}`): ManifestEntry => ({ i, kind: 'dir', path });
const pg = (entries: ManifestEntry[], page = 0, pages = 1): CtrlManifest => ({
  type: 'manifest',
  page,
  pages,
  entries,
});
const rejects = (p: CtrlManifest) => {
  try {
    new ManifestAssembler().add(p);
  } catch (e) {
    return (e as { code?: string }).code;
  }
};

describe('ManifestAssembler hardening', () => {
  it.each([
    ['file after dir', pg([d(0), f(1)])],
    ['short id', pg([{ ...f(0), id: Buffer.alloc(15).toString('base64url') } as ManifestEntry])],
    ['negative size', pg([f(0, 'a', -1)])],
    ['fractional size', pg([f(0, 'a', 1.5)])],
    ['size over maxFileSize', pg([f(0, 'a', P.manifest.maxFileSize + 1)])],
    ['total over safe integer', pg([f(0, 'a', P.manifest.maxFileSize), f(1, 'b', 1)])],
    ['name over maxNameBytes', pg([f(0, 'x'.repeat(P.manifest.maxNameBytes + 1))])],
    [
      'page over pageMaxBytes',
      pg(
        [f(0, 'a'.repeat(250) + '/' + 'b'.repeat(250))].concat(
          Array.from({ length: 199 }, (_, k) =>
            f(k + 1, 'c'.repeat(250) + '/' + 'e'.repeat(250) + String(k)),
          ),
        ),
      ),
    ],
  ])('%s -> bad_manifest', (_n, p) => expect(rejects(p)).toBe('bad_manifest'));

  it('a rejected page leaves the assembler unchanged', () => {
    const m = new ManifestAssembler();
    expect(() => m.add(pg([f(0), f(2)], 0, 2))).toThrow();
    expect(m.entries).toHaveLength(0);
    m.add(pg([f(0)], 0, 2));
    m.add(pg([f(1)], 1, 2));
    expect(m.complete).toBe(true);
  });

  it('files then dirs across pages is accepted; file after dir across pages is not', () => {
    const m = new ManifestAssembler();
    m.add(pg([f(0), d(1)], 0, 2));
    expect(() => m.add(pg([f(2)], 1, 2))).toThrow();
  });

  it('paginate output assembles', () => {
    const es = [...Array.from({ length: 450 }, (_, i) => f(i)), d(450)];
    const m = new ManifestAssembler();
    for (const p of paginate(es)) m.add(p);
    expect(m.entries).toEqual(es);
    expect(m.totalBytes).toBe(450);
  });

  it('rejects pages over maxEntries and the endless empty-pages attack', () => {
    expect(rejects(pg([f(0)], 0, P.manifest.maxEntries + 1))).toBe('bad_manifest');
    expect(rejects(pg([], 0, 2))).toBe('bad_manifest');
    const m = new ManifestAssembler();
    m.add(pg([f(0)], 0, 3));
    expect(() => m.add(pg([], 1, 3))).toThrow();
    expect(rejects(pg([], 0, 1))).toBeUndefined();
  });

  it('measures path and name bytes after NFC', () => {
    const raw = '\u0915\u093c'.repeat(85); // 255 bytes raw, 510 as NFC
    expect(rejects(pg([f(0, raw)]))).toBe('bad_manifest');
  });

  it('stores its own frozen copies', () => {
    const e = f(0, 'a');
    const m = new ManifestAssembler();
    m.add(pg([e]));
    e.path = 'zzz';
    expect(m.entries[0]?.path).toBe('a');
    expect(m.files[0]).toBe(m.entries[0]);
    expect(Object.isFrozen(m.entries[0])).toBe(true);
  });
});
