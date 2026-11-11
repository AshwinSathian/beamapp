import { describe, expect, it } from 'vitest';
import { senderRows } from './senderRows';

const files = [
  { path: 'a.txt', kind: 'file', size: 10 },
  { path: 'Photos/b.jpg', kind: 'file', size: 20 },
  { path: 'c.bin', kind: 'file', size: 30 },
] as const;

describe('senderRows', () => {
  it('marks done, active and queued from byte counts while sending', () => {
    const r = senderRows(files, 'sending', { sentBytes: 20, ackedBytes: 10 }, []);
    expect(r.map((x) => x.status)).toEqual(['done', 'active', 'queued']);
    expect(r[1]).toMatchObject({ name: 'b.jpg', path: 'Photos', progress: 0.5 });
  });
  it('shows failed reasons and done on partial', () => {
    const r = senderRows(files, 'partial', { sentBytes: 60, ackedBytes: 60 }, [
      { fileIdx: 2, reason: 'changed' },
    ]);
    expect(r.map((x) => x.status)).toEqual(['done', 'done', 'failed']);
    expect(r[2]?.reason).toBe('Changed while sending');
  });
  it('is idle before connecting', () => {
    expect(
      senderRows(files, 'pick', { sentBytes: 0, ackedBytes: 0 }, []).every((x) => x.status === 'idle'),
    ).toBe(true);
  });
});
