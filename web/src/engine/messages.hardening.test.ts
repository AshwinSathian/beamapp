// ENG-MSG hardening: u32 caps; page entry count is capped here (bad_manifest) to bound parsing, byte size is manifest.ts's job.
import { describe, expect, it } from 'vitest';
import { parseCtrl } from './messages';
import { P } from './params';

const U32 = 0xffffffff;
describe('parseCtrl u32 caps', () => {
  it.each([
    [{ type: 'ack', fileIdx: U32 + 1, next: 0 }],
    [{ type: 'position', fileIdx: U32 + 1, next: 0 }],
    [{ type: 'resume', epoch: U32 + 1 }],
    [{ type: 'fileFailed', fileIdx: U32 + 1, reason: 'changed' }],
    [{ type: 'done', digests: [{ fileIdx: U32 + 1, blake3: 'A'.repeat(43) }] }],
    [{ type: 'manifest', page: 0, pages: 1, entries: [{ i: U32 + 1, kind: 'dir', path: 'a' }] }],
  ])('rejects %j', (m) => {
    expect(() => parseCtrl(m)).toThrow(expect.objectContaining({ code: 'bad_message' }));
  });
  it('accepts u32 max and a large next', () => {
    expect(parseCtrl({ type: 'ack', fileIdx: U32, next: 2 ** 40 })).toEqual({
      type: 'ack',
      fileIdx: U32,
      next: 2 ** 40,
    });
  });
});

describe('parseCtrl manifest page cap', () => {
  const page = (n: number) => ({
    type: 'manifest',
    page: 0,
    pages: 1,
    entries: Array.from({ length: n }, (_, i) => ({ i, kind: 'dir', path: 'a' })),
  });
  it('rejects more than pageMaxEntries before parsing entries', () => {
    expect(() => parseCtrl(page(P.manifest.pageMaxEntries + 1))).toThrow(
      expect.objectContaining({ code: 'bad_manifest' }),
    );
  });
  it('accepts exactly pageMaxEntries', () => {
    expect(parseCtrl(page(P.manifest.pageMaxEntries))).toMatchObject({ type: 'manifest' });
  });
});
