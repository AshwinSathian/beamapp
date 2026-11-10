// ENG-MSG hardening: u32 caps; page size is ManifestAssembler's job (manifest.ts), not parseCtrl's.
import { describe, expect, it } from 'vitest';
import { parseCtrl } from './messages';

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
