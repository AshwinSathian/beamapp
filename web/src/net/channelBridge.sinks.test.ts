// Q68: sinkHandlers reserves a file index before awaiting the open.
import { describe, expect, it } from 'vitest';
import type { FileSink } from '../engine/io';
import { sinkHandlers } from './channelBridge';

const sink = (): FileSink => ({
  write: () => Promise.resolve(),
  close: () => Promise.resolve(),
  abort: () => Promise.resolve(),
});
const p = (fileIdx: number) => ({ fileIdx, segments: ['a'], size: 1 });

describe('sinkHandlers index reservation', () => {
  it('two concurrent sinkOpen for one index: the second is refused, open runs once', async () => {
    let opens = 0;
    const h = sinkHandlers(async () => {
      opens++;
      await new Promise((r) => setTimeout(r, 5));
      return sink();
    });
    const [a, b] = await Promise.allSettled([h.sinkOpen(p(0)), h.sinkOpen(p(0))]);
    expect([a.status, b.status]).toEqual(['fulfilled', 'rejected']);
    expect(opens).toBe(1);
  });
  it('a failed open frees the index; an open index stays refused until closed (then it may open again)', async () => {
    let fail = true;
    const h = sinkHandlers(() => (fail ? Promise.reject(new Error('x')) : Promise.resolve(sink())));
    await expect(h.sinkOpen(p(0))).rejects.toThrow('x');
    fail = false;
    await h.sinkOpen(p(0));
    await expect(h.sinkOpen(p(0))).rejects.toThrow('duplicate sink');
    await h.sinkClose({ fileIdx: 0 });
    await h.sinkOpen(p(0)); // peerlink.harden.test.ts pins this
  });
  it('different indexes open independently', async () => {
    const h = sinkHandlers(() => Promise.resolve(sink()));
    await Promise.all([h.sinkOpen(p(0)), h.sinkOpen(p(1))]);
  });
});
