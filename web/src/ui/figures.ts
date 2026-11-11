// Transfer figures for the beam screens (copy.md 2). The formats live in format.ts (Q55).
export { formatEta, formatProgress, formatSize, formatSpeed } from './format';

export const clamp01 = (p: number) => (Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0);

/** Live percent: integer floor in 0..100 (never rounds up to 100 before done). */
export const percentFloor = (p01: number) => {
  const p = clamp01(p01);
  // 0.29 * 100 is 28.999999999999996: the epsilon keeps the floor exact; 100 only when p is 1.
  return p >= 1 ? 100 : Math.min(99, Math.floor(p * 100 + 1e-9));
};

/** Exact integer percent of bytes (no float division): flows derive the percent with this, never `done / total * 100`. */
export const percentOf = (done: number, total: number) =>
  total > 0 ? Math.min(100, Math.floor((Math.max(0, done) * 100) / total)) : 0;

/** 10% bucket (0..10) the live region announces on crossing. */
export const announceBucket = (p01: number) => Math.floor(clamp01(p01) * 10);
