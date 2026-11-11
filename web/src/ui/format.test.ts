import { describe, expect, it } from 'vitest';
import {
  formatCount,
  formatCountdown,
  formatElapsed,
  formatEta,
  formatProgress,
  formatSize,
  formatSpeed,
  formatTextSize,
} from './format';

const N = ' ';
describe('format (copy.md 2)', () => {
  it('sizes: 3 significant figures, decimal units, NBSP', () => {
    expect(formatSize(812, 'en')).toBe(`812${N}B`);
    expect(formatSize(1_710_000_000, 'en')).toBe(`1.71${N}GB`);
    expect(formatSize(2_400_000, 'en')).toBe(`2.4${N}MB`);
    expect(formatSize(48_200_000, 'en')).toBe(`48.2${N}MB`);
    expect(formatSize(999_900, 'en')).toBe(`1${N}MB`);
    expect(formatSize(-1, 'en')).toBe(`0${N}B`);
    expect(formatSize(Number.NaN, 'en')).toBe(`0${N}B`);
  });
  it('progress, speed, time left', () => {
    expect(formatProgress(1_100_000_000, 1_720_000_000, 'en')).toBe(`1.10 / 1.72${N}GB`);
    expect(formatProgress(533_200_000, 1_720_000_000, 'en')).toBe(`0.53 / 1.72${N}GB`);
    expect(formatProgress(5, 800, 'en')).toBe(`5 / 800${N}B`);
    expect(formatProgress(1e9, 1e9, 'en')).toBe(`1.00 / 1.00${N}GB`);
    expect(formatSpeed(11_600_000, 'en')).toBe(`11.6${N}MB/s`);
    expect(formatSpeed(1_040_000_000, 'en')).toBe(`1.04${N}GB/s`);
    expect(formatSpeed(null)).toBe('—');
    expect([formatEta(13), formatEta(124), formatEta(4360), formatEta(null)]).toEqual([
      '0:13',
      '2:04',
      '1:12:40',
      '—',
    ]);
  });
  it('elapsed, expiry countdown, text size, count', () => {
    expect(formatElapsed(38)).toBe('38 seconds');
    expect(formatElapsed(1)).toBe('1 second');
    expect(formatElapsed(119)).toBe('119 seconds');
    expect(formatElapsed(125)).toBe(`2 min${N}5${N}s`);
    expect(formatCountdown(892)).toBe('14:52');
    expect(formatCountdown(-3)).toBe('00:00');
    expect(formatTextSize(100, 'en')).toBe(`0.1${N}KB`);
    expect(formatTextSize(32_768, 'en')).toBe(`32${N}KB`);
    expect(formatCount(10_000, 'en')).toBe('10,000');
  });
});
