import { describe, expect, it } from 'vitest';
import {
  announceBucket,
  clamp01,
  formatEta,
  formatProgress,
  formatSize,
  formatSpeed,
  percentFloor,
  percentOf,
} from './figures';

const N = ' ';
describe('figures', () => {
  it('sizes use 3 significant figures and NBSP', () => {
    expect(formatSize(812, 'en')).toBe(`812${N}B`);
    expect(formatSize(1_710_000_000, 'en')).toBe(`1.71${N}GB`);
    expect(formatSize(2_400_000, 'en')).toBe(`2.4${N}MB`);
    expect(formatSize(0, 'en')).toBe(`0${N}B`);
    expect(formatSize(-5, 'en')).toBe(`0${N}B`);
  });
  it('rolls over at 1000 of a unit', () => {
    expect(formatSize(999_900, 'en')).toBe(`1${N}MB`);
    expect(formatSize(1000, 'en')).toBe(`1${N}kB`);
  });
  it('progress uses the total unit for both', () => {
    expect(formatProgress(1_100_000_000, 1_720_000_000, 'en')).toBe(`1.10 / 1.72${N}GB`);
    expect(formatProgress(533_200_000, 1_720_000_000, 'en')).toBe(`0.53 / 1.72${N}GB`);
    expect(formatProgress(5, 800, 'en')).toBe(`5 / 800${N}B`);
    expect(formatProgress(9e9, 1e9, 'en')).toBe(`1.00 / 1.00${N}GB`);
  });
  it('speed and eta', () => {
    expect(formatSpeed(48_200_000, 'en')).toBe(`48.2${N}MB/s`);
    expect(formatSpeed(1_040_000_000, 'en')).toBe(`1.04${N}GB/s`);
    expect(formatSpeed(null)).toBe('—');
    expect(formatEta(13)).toBe('0:13');
    expect(formatEta(124)).toBe('2:04');
    expect(formatEta(4360)).toBe('1:12:40');
    expect(formatEta(null)).toBe('—');
    expect(formatEta(Number.NaN)).toBe('—');
  });
  it('clamps and floors', () => {
    expect(clamp01(-1)).toBe(0);
    expect(clamp01(2)).toBe(1);
    expect(clamp01(Number.NaN)).toBe(0);
    expect(percentFloor(0.999)).toBe(99);
    expect(percentFloor(0.64)).toBe(64);
    expect([0.29, 0.57, 0.58].map(percentFloor)).toEqual([29, 57, 58]);
    expect(percentFloor(1)).toBe(100);
    expect(percentOf(29, 100)).toBe(29);
    expect(percentOf(57, 100)).toBe(57);
    expect(percentOf(58, 100)).toBe(58);
    expect(percentOf(999, 1000)).toBe(99);
    expect(percentOf(5, 0)).toBe(0);
    expect(announceBucket(0.099)).toBe(0);
    expect(announceBucket(0.1)).toBe(1);
    expect(announceBucket(1)).toBe(10);
  });
});
