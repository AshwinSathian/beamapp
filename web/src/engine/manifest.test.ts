// ENG-MANIFEST. Spec: protocol.md 5.1, params manifest.*. Every assembler rejection is ProtocolError('bad_manifest').
// Byte limit: the UTF-8 length of JSON.stringify(page) must not exceed manifest.pageMaxBytes.
import { describe, expect, it } from 'vitest';
import { ProtocolError } from './errors';
import { ManifestAssembler, paginate } from './manifest';
import type { CtrlManifest, ManifestEntry } from './messages';
import { P } from './params';

const id = Buffer.alloc(16, 7).toString('base64url');
const file = (i: number, path = `f${i}.bin`, size = i): ManifestEntry => ({
  i,
  kind: 'file',
  id,
  path,
  size,
});
const page = (p: number, pages: number, entries: ManifestEntry[]): CtrlManifest => ({
  type: 'manifest',
  page: p,
  pages,
  entries,
});

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ProtocolError);
    return (e as ProtocolError).code;
  }
  return undefined;
}

describe('paginate', () => {
  it('splits by entry count', () => {
    const entries = Array.from({ length: 450 }, (_, i) => file(i));
    const pages = paginate(entries);
    expect(pages.map((p) => p.entries.length)).toEqual([200, 200, 50]);
    expect(pages.map((p) => [p.page, p.pages])).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
    ]);
    expect(pages.flatMap((p) => p.entries)).toEqual(entries);
  });
  it('splits by byte size', () => {
    const entries = Array.from({ length: 150 }, (_, i) =>
      file(i, `${'d'.repeat(200)}/${'n'.repeat(250)}${i}`),
    );
    const pages = paginate(entries);
    expect(pages.length).toBeGreaterThan(1);
    for (const p of pages) {
      expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(P.manifest.pageMaxBytes);
      expect(p.entries.length).toBeLessThanOrEqual(P.manifest.pageMaxEntries);
    }
    expect(pages.flatMap((p) => p.entries)).toEqual(entries);
  });
  it('an empty manifest is one empty page (text-only send)', () => {
    expect(paginate([])).toEqual([page(0, 1, [])]);
  });
});

describe('ManifestAssembler', () => {
  it('assembles pages in order and exposes files and totals', () => {
    const entries: ManifestEntry[] = [
      file(0, 'a/x', 10),
      file(1, 'a/y', 5),
      { i: 2, kind: 'dir', path: 'a/empty' },
    ];
    const m = new ManifestAssembler();
    expect(m.complete).toBe(false);
    m.add(page(0, 2, entries.slice(0, 2)));
    expect(m.complete).toBe(false);
    m.add(page(1, 2, entries.slice(2)));
    expect(m.complete).toBe(true);
    expect(m.entries).toEqual(entries);
    expect(m.files.map((f) => f.i)).toEqual([0, 1]);
    expect(m.totalBytes).toBe(15);
  });

  const cases: [string, CtrlManifest[]][] = [
    ['page out of order', [page(1, 2, [file(0)])]],
    ['pages count changes', [page(0, 2, [file(0)]), page(1, 3, [file(1)])]],
    ['index gap', [page(0, 1, [file(0), file(2)])]],
    ['duplicate index', [page(0, 1, [file(0), file(0)])]],
    ['first index not 0', [page(0, 1, [file(1)])]],
    ['add after complete', [page(0, 1, [file(0)]), page(1, 1, [file(1)])]],
    [
      'path depth over maxDepth',
      [
        page(0, 1, [
          file(
            0,
            Array(P.manifest.maxDepth + 1)
              .fill('d')
              .join('/'),
          ),
        ]),
      ],
    ],
    ['segment over maxNameBytes', [page(0, 1, [file(0, 'é'.repeat(128))])]],
    ['path over maxPathBytes', [page(0, 1, [file(0, Array(6).fill('x'.repeat(200)).join('/'))])]],
    [
      'more than pageMaxEntries on one page',
      [
        page(
          0,
          1,
          Array.from({ length: P.manifest.pageMaxEntries + 1 }, (_, i) => file(i)),
        ),
      ],
    ],
  ];
  it.each(cases)('%s -> bad_manifest', (_n, pages) => {
    const m = new ManifestAssembler();
    expect(code(() => pages.forEach((p) => m.add(p)))).toBe('bad_manifest');
  });

  it('more than maxEntries in total -> bad_manifest', () => {
    const m = new ManifestAssembler();
    const per = P.manifest.pageMaxEntries;
    const pages = Math.ceil((P.manifest.maxEntries + 1) / per);
    expect(
      code(() => {
        for (let p = 0; p < pages; p++) {
          m.add(
            page(
              p,
              pages,
              Array.from({ length: per }, (_, k) => ({
                i: p * per + k,
                kind: 'dir',
                path: `d${p * per + k}`,
              })),
            ),
          );
        }
      }),
    ).toBe('bad_manifest');
  });
});
