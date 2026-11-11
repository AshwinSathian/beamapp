import { describe, expect, it } from 'vitest';
import { encode } from 'uqr';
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
  it('uqr border 4 already holds the quiet zone: size = matrix side, outer 4 rings light', () => {
    const r = encode('https://beam.example/#k', { ecc: 'M', border: 4 });
    expect(r.data.length).toBe(r.size);
    for (let i = 0; i < 4; i++) {
      expect(r.data[i]!.some(Boolean)).toBe(false);
      expect(r.data[r.size - 1 - i]!.some(Boolean)).toBe(false);
      expect(r.data.some((row) => row[i] || row[r.size - 1 - i])).toBe(false);
    }
    expect(qrPath(r.data)).not.toBe('');
  });
});
