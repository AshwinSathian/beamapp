// Number formats for the transfer figures (copy.md 2). UI-FILES may fold these into format.ts (Q54).
const NBSP = ' ';
const UNITS = ['B', 'kB', 'MB', 'GB', 'TB'] as const;

const sig3 = (n: number, locale?: string) =>
  new Intl.NumberFormat(locale, { minimumSignificantDigits: 3, maximumSignificantDigits: 3 }).format(n);
const int = (n: number, locale?: string) =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(n);

/** Smallest unit index whose 3-significant-figure value stays below 1000 (so 999.9 kB rolls to 1.00 MB). */
function unitIndex(bytes: number): number {
  let i = 0;
  let v = bytes;
  while (i < UNITS.length - 1 && Number(v.toPrecision(3)) >= 1000) {
    v /= 1000;
    i++;
  }
  return i;
}

const num = (bytes: number, i: number, locale?: string) =>
  i === 0 ? int(bytes, locale) : sig3(bytes / 1000 ** i, locale);

const clampBytes = (b: number) => (Number.isFinite(b) && b > 0 ? b : 0);

/** `812 B`, `2.40 MB`, `1.71 GB`: 3 significant figures, decimal units, NBSP before the unit. */
export function formatSize(bytes: number, locale?: string): string {
  const b = clampBytes(bytes);
  const i = unitIndex(b);
  return `${num(b, i, locale)}${NBSP}${UNITS[i]}`;
}

/** `1.10 / 1.72 GB`: both numbers in the larger unit (the total's). */
export function formatProgress(done: number, total: number, locale?: string): string {
  const t = clampBytes(total);
  const d = Math.min(clampBytes(done), t);
  const i = unitIndex(t);
  return `${num(d, i, locale)} / ${num(t, i, locale)}${NBSP}${UNITS[i]}`;
}

/** `48.2 MB/s`; `—` when unknown. */
export function formatSpeed(bytesPerSec: number | null, locale?: string): string {
  return bytesPerSec === null ? '—' : `${formatSize(bytesPerSec, locale)}/s`;
}

/** `m:ss` under an hour, `h:mm:ss` above; `—` when unknown. */
export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—';
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export const clamp01 = (p: number) => (Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0);

/** Live percent: integer floor in 0..100 (never rounds up to 100 before done). */
export const percentFloor = (p01: number) => Math.floor(clamp01(p01) * 100);

/** 10% bucket (0..10) the live region announces on crossing. */
export const announceBucket = (p01: number) => Math.floor(clamp01(p01) * 10);
