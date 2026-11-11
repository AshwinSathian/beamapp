// "{Browser} on {OS}" from the user agent (copy.md 3, device labels). Unknown parts become "Browser" / "this device".
// The label is sent sealed as `peerInfo` and shown by the other side as untrusted text (screens.md send-allow).
const BROWSERS: readonly [RegExp, string][] = [
  [/Edg(e|A|iOS)?\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/FxiOS|Firefox\//, 'Firefox'],
  [/CriOS|Chrome\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];
const SYSTEMS: readonly [RegExp, string][] = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/CrOS/, 'ChromeOS'],
  [/Mac OS X|Macintosh/, 'macOS'],
  [/Linux|X11/, 'Linux'],
];

export function deviceLabel(userAgent: string): string {
  const b = BROWSERS.find(([re]) => re.test(userAgent))?.[1] ?? 'Browser';
  const o = SYSTEMS.find(([re]) => re.test(userAgent))?.[1] ?? 'this device';
  return `${b} on ${o}`;
}
