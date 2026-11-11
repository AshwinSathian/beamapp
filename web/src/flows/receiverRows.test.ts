import { describe, expect, it } from 'vitest';
import { receiverRows } from './receiverRows';
import type { ReceiveEntry } from './receiver.deps';

const entries: ReceiveEntry[] = [
  { i: 0, kind: 'file', name: 'a.bin', size: 100 },
  { i: 1, kind: 'dir', name: 'empty', size: 0 },
  { i: 2, kind: 'file', name: 'b.bin', dir: 'p', size: 300 },
];
const s = (over: object) => ({
  phase: 'receiving' as const,
  progress: { writtenBytes: 0, totalBytes: 400 },
  doneFiles: [] as number[],
  failedFiles: [] as { fileIdx: number; reason: 'write_failed' }[],
  verified: {} as Record<number, boolean>,
  verify: false,
  ...over,
});

describe('receiverRows', () => {
  it('lists files only; the active row follows written bytes', () => {
    const r = receiverRows(entries, s({ progress: { writtenBytes: 150, totalBytes: 400 }, doneFiles: [0] }));
    expect(r.map((x) => x.status)).toEqual(['done', 'active']);
    expect(r[1]?.progress).toBeCloseTo(50 / 300);
    expect(r[1]?.path).toBe('p');
  });
  it('before saving every row is idle', () => {
    expect(receiverRows(entries, s({ phase: 'reviewing' })).map((x) => x.status)).toEqual(['idle', 'idle']);
  });
  it('Verified only with a matching digest result; a mismatch is a failed row', () => {
    const r = receiverRows(
      entries,
      s({ phase: 'done', verify: true, doneFiles: [0, 2], verified: { 0: true, 2: false } }),
    );
    expect(r[0]).toMatchObject({ status: 'done', note: 'Verified' });
    expect(r[1]).toMatchObject({ status: 'failed', reason: 'Didn’t match. Send it again.' });
    const none = receiverRows(
      entries,
      s({ phase: 'done', verify: false, doneFiles: [0, 2], verified: { 0: true } }),
    );
    expect(none.some((x) => x.note)).toBe(false);
  });
  it('a failed file shows its reason', () => {
    const r = receiverRows(entries, s({ failedFiles: [{ fileIdx: 2, reason: 'write_failed' }] }));
    expect(r[1]).toMatchObject({ status: 'failed', reason: 'Couldn’t be saved here' });
  });
});
