import { describe, expect, it } from 'vitest';
import { rafLatch } from './rafLatch';

function fakeRaf() {
  const q = new Map<number, () => void>();
  let n = 0;
  return {
    raf: (cb: () => void) => (q.set(++n, cb), n),
    caf: (id: number) => void q.delete(id),
    frame: () => [...q.entries()].forEach(([id, cb]) => (q.delete(id), cb())),
    size: () => q.size,
  };
}

describe('rafLatch', () => {
  it('applies only the latest value, once per frame', () => {
    const f = fakeRaf();
    const seen: number[] = [];
    const l = rafLatch<number>((v) => seen.push(v), f.raf, f.caf);
    l.push(1);
    l.push(2);
    l.push(3);
    expect(f.size()).toBe(1);
    expect(seen).toEqual([]);
    f.frame();
    expect(seen).toEqual([3]);
    l.push(4);
    f.frame();
    expect(seen).toEqual([3, 4]);
  });
  it('cancel drops the pending value', () => {
    const f = fakeRaf();
    const seen: number[] = [];
    const l = rafLatch<number>((v) => seen.push(v), f.raf, f.caf);
    l.push(1);
    l.cancel();
    f.frame();
    expect(seen).toEqual([]);
    expect(f.size()).toBe(0);
  });
});
