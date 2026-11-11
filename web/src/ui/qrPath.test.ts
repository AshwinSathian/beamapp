import { describe, expect, it } from 'vitest';
import { qrPath } from './qrPath';

describe('qrPath', () => {
  it('merges horizontal runs and skips light modules', () => {
    expect(
      qrPath([
        [true, true, false, true],
        [false, false, false, false],
        [false, true, true, true],
      ]),
    ).toBe('M0 0h2v1h-2zM3 0h1v1h-1zM1 2h3v1h-3z');
  });
  it('empty matrix and all-light rows give an empty path', () => {
    expect(qrPath([])).toBe('');
    expect(qrPath([[false, false]])).toBe('');
  });
  it('covers exactly the dark modules', () => {
    const m = [
      [true, false, true],
      [true, true, true],
      [false, true, false],
    ];
    const covered = new Set<string>();
    for (const r of qrPath(m).matchAll(/M(\d+) (\d+)h(\d+)/g))
      for (let i = 0; i < Number(r[3]); i++) covered.add(`${Number(r[1]) + i},${r[2]}`);
    const dark = new Set<string>();
    m.forEach((r, y) => r.forEach((v, x) => v && dark.add(`${x},${y}`)));
    expect(covered).toEqual(dark);
  });
});
