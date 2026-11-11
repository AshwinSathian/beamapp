// Number, size and time formats (copy.md 2). One home for every figure; figures.ts re-exports the transfer ones (Q55).
const NBSP = ' ';
const UNITS = ['B', 'kB', 'MB', 'GB', 'TB'] as const;

// Intl.NumberFormat is costly to build and these run per row per frame: one instance per locale and options.
const cache = new Map<string, Intl.NumberFormat>();
const nf = (locale: string | undefined, o: Intl.NumberFormatOptions) => {
  const k = `${locale ?? ''}|${JSON.stringify(o)}`;
  let f = cache.get(k);
  if (!f) cache.set(k, (f = new Intl.NumberFormat(locale, o)));
  return f;
};

const sig3 = (n: number, locale?: string) =>
  nf(locale, { minimumSignificantDigits: 3, maximumSignificantDigits: 3 }).format(n);
const int = (n: number, locale?: string) => nf(locale, { maximumFractionDigits: 0 }).format(n);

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

// One rule (Q54): sizes and speeds keep at most 3 significant figures, trailing zeros dropped (2.4 MB, 1.71 GB).
const max3 = (n: number, locale?: string) => nf(locale, { maximumSignificantDigits: 3 }).format(n);
const fracDigits = (s: string) => (s.split(/[.,٫]/)[1] ?? '').length;
const fixed = (n: number, d: number, locale?: string) =>
  nf(locale, { minimumFractionDigits: d, maximumFractionDigits: d }).format(n);

const clampBytes = (b: number) => (Number.isFinite(b) && b > 0 ? b : 0);

/** `812 B`, `2.4 MB`, `1.71 GB`: up to 3 significant figures, decimal units, NBSP before the unit. */
export function formatSize(bytes: number, locale?: string): string {
  const b = clampBytes(bytes);
  const i = unitIndex(b);
  return `${i === 0 ? int(b, locale) : max3(b / 1000 ** i, locale)}${NBSP}${UNITS[i]}`;
}

/** `1.10 / 1.72 GB`: both in the total's unit; the total keeps 3 s.f. with zeros, done uses its decimals. */
export function formatProgress(done: number, total: number, locale?: string): string {
  const t = clampBytes(total);
  const d = Math.min(clampBytes(done), t);
  const i = unitIndex(t);
  if (i === 0) return `${int(d, locale)} / ${int(t, locale)}${NBSP}${UNITS[0]}`;
  const tot = sig3(t / 1000 ** i, locale);
  return `${fixed(d / 1000 ** i, fracDigits(tot), locale)} / ${tot}${NBSP}${UNITS[i]}`;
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

/** `38 seconds` under 2 minutes, then `2 min 5 s` (done screen). */
export function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  if (s < 120) return `${s} ${s === 1 ? 'second' : 'seconds'}`;
  return `${Math.floor(s / 60)} min${NBSP}${s % 60}${NBSP}s`;
}

/** `mm:ss` link expiry countdown. */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** The one binary exception: `0.1 KB`, `32 KB` (KB = 1,024 bytes, the text limit is 32,768). */
export function formatTextSize(bytes: number, locale?: string): string {
  const n = nf(locale, { maximumFractionDigits: 1 }).format(clampBytes(bytes) / 1024);
  return `${n}${NBSP}KB`;
}

/** Grouped numerals: `10,000`. */
export const formatCount = (n: number, locale?: string) => int(n, locale);
