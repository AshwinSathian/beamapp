// Reads a duration token ("160ms", "2.4s", "0ms"). Absent or unparsable (jsdom, no stylesheet) gives `fallback`;
// a real "0ms" stays 0 (reduced motion zeroes --b-dur-fast).
export function cssMs(value: string, fallback: number): number {
  const m = /^(\d*\.?\d+)(ms|s)$/.exec(value.trim());
  if (!m) return fallback;
  return Number(m[1]) * (m[2] === 's' ? 1000 : 1);
}
