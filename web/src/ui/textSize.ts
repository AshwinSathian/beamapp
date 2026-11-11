// Text note size (copy.md 2 "Text size"): the one binary exception, KB = 1,024 bytes, one decimal, because the
// limit is 32,768 bytes. The count is UTF-8 bytes, as the limit is.
const NBSP = ' ';
const one = new Intl.NumberFormat('en', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });

export const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

/** "0.1 KB of 32 KB" (send.text.count). */
export const textCount = (used: number, max: number): string =>
  `${one.format(used / 1024)}${NBSP}KB of ${whole.format(max / 1024)}${NBSP}KB`;
