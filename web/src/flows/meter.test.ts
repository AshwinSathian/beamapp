import { describe, expect, it } from 'vitest';
import { Meter } from './meter';

describe('Meter', () => {
  it('has no time left in the first 2 s, then estimates', () => {
    const m = new Meter();
    m.push(0, 0);
    m.push(1000, 10_000_000);
    expect(m.read(1000, 100_000_000).secondsLeft).toBeNull();
    m.push(2000, 20_000_000);
    const r = m.read(2000, 100_000_000);
    expect(r.bytesPerSec).toBeCloseTo(10_000_000);
    expect(r.secondsLeft).toBe(8);
  });
  it('stalls to null after 5 s and decays speed; paused nulls both', () => {
    const m = new Meter();
    m.push(0, 0);
    m.push(3000, 30_000_000);
    expect(m.read(9000, 100_000_000).secondsLeft).toBeNull();
    expect(m.read(9000, 100_000_000).bytesPerSec).toBeLessThan(10_000_000);
    expect(m.read(3000, 100_000_000, true)).toEqual({ bytesPerSec: null, secondsLeft: null });
  });
});
