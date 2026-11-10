// sinks.md 5. Pure: no DOM.
import { SinkError } from './errors';
import { P } from './params';

// sinks.md 5 rules 3 and 5; not in params.json.
const MAX_EXT_BYTES = 16;
const MAX_PATH_UNITS = 260;

const enc = new TextEncoder();
const byteLen = (s: string) => enc.encode(s).length;
// eslint-disable-next-line no-control-regex
const STRIP = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const TRAIL = /[. ]+$/;

/** Split at the last dot (not a leading one): [base, ext incl. dot]. */
function splitExt(name: string): [string, string] {
  const i = name.lastIndexOf('.');
  return i > 0 ? [name.slice(0, i), name.slice(i)] : [name, ''];
}

/** Drop code points from the end of base until base+suffix+ext fits both budgets; null if base would be empty. */
function fit(base: string, suffix: string, ext: string, maxBytes: number, maxUnits: number): string | null {
  const cps = Array.from(base);
  const fixed = suffix + ext;
  let bytes = byteLen(base) + byteLen(fixed);
  let units = base.length + fixed.length;
  while (cps.length > 0 && (bytes > maxBytes || units > maxUnits)) {
    const c = cps.pop() as string;
    bytes -= byteLen(c);
    units -= c.length;
  }
  return cps.length > 0 ? cps.join('') + suffix + ext : null;
}

/** Truncate, then apply rule 2 to the result (trailing strip, reserved prefix) so truncation cannot undo it. */
function build(base: string, suffix: string, ext: string, maxBytes: number, maxUnits: number): string | null {
  for (let pre = 0; pre <= 1; pre++) {
    let c = fit(base, suffix, ext, maxBytes - pre, maxUnits - pre);
    if (c !== null && !suffix && !ext) c = c.replace(TRAIL, '') || null;
    if (c === null) return null;
    if (pre === 0 && RESERVED.test((c.split('.')[0] as string).replace(TRAIL, ''))) continue; // refit with room for '_'
    return pre ? '_' + c : c;
  }
  return null;
}

/** sinks.md 5 rule 2-3 for one segment. Never returns '' (empty becomes '_'). */
export function sanitizeSegment(seg: string): string {
  const s = seg
    .replace(/\p{Cs}/gu, '\ufffd') // lone surrogates only; FSA would map them to U+FFFD and collide
    .normalize('NFC')
    .replace(STRIP, '')
    .replace(/[<>:"|?*]/g, '_')
    .replace(TRAIL, '')
    .normalize('NFC'); // stripping can leave a new composable pair
  if (s === '') return '_';
  let [base, ext] = splitExt(s);
  if (byteLen(ext) - 1 > MAX_EXT_BYTES) [base, ext] = [s, ''];
  return build(base, '', ext, P.manifest.maxNameBytes, Infinity) ?? '_';
}

/** sinks.md 5 rule 1 then sanitizeSegment per segment. SinkError('bad_path') on '', '/x', '..', '.', '\\', 'C:'. */
export function splitAndSanitize(path: string): string[] {
  const segs = path.split('/');
  // '' covers empty path, leading '/', and 'a//b'.
  if (
    segs.some((s) => s === '' || s === '.' || s === '..' || s.includes('\\')) ||
    /^[A-Za-z]:/.test(segs[0] as string)
  ) {
    throw new SinkError('bad_path');
  }
  return segs.map(sanitizeSegment);
}

interface Node {
  name: string;
  isDir: boolean;
  kids: Map<string, Node>;
  next: Map<string, number>; // per truncated stem+ext+digit width: first suffix not yet tried
}
const fold = (s: string) => s.normalize('NFC').toLocaleLowerCase('und');

/** sinks.md 5 rules 4-5. One per transfer. */
export class PathAllocator {
  private root: Node = { name: '', isDir: true, kids: new Map(), next: new Map() };

  allocate(segments: string[], kind: 'file' | 'dir'): string[] {
    let dir = this.root;
    const out: string[] = [];
    for (const seg of segments.slice(0, -1)) {
      let n = dir.kids.get(fold(seg));
      if (!n) {
        n = { name: seg, isDir: true, kids: new Map(), next: new Map() };
        dir.kids.set(fold(seg), n);
      } else if (!n.isDir) {
        throw new SinkError('bad_path'); // a file already owns this folded name
      }
      out.push(n.name);
      dir = n;
    }
    const last = (segments[segments.length - 1] as string).normalize('NFC');
    const existing = dir.kids.get(fold(last));
    // An explicit dir entry for a directory already created as a parent is the same directory.
    if (kind === 'dir' && existing?.isDir) return [...out, existing.name];

    const prefix = out.length ? out.join('/').length + 1 : 0;
    const [base, ext] = splitExt(last);
    const budget = (suffix: string) =>
      build(base, suffix, ext, P.manifest.maxNameBytes, MAX_PATH_UNITS - prefix);
    const take = (cand: string) => {
      dir.kids.set(fold(cand), { name: cand, isDir: kind === 'dir', kids: new Map(), next: new Map() });
      return [...out, cand];
    };
    const plain = budget('');
    if (plain === null) throw new SinkError('path_too_long');
    if (!dir.kids.has(fold(plain))) return take(plain);
    // The counter is keyed by the truncated stem + ext + digit width (what actually yields the candidate), so distinct
    // originals that truncate to the same stem share it. Uniqueness never depends on it: kids.has stays authoritative.
    for (let d = 1; ; d++) {
      const probe = budget(` (${'0'.repeat(d)})`);
      if (probe === null) throw new SinkError('path_too_long');
      const key = fold(probe);
      const end = 10 ** d;
      for (let n = Math.max(dir.next.get(key) ?? 0, end / 10); n < end; n++) {
        const cand = budget(` (${n})`);
        if (cand === null) throw new SinkError('path_too_long');
        if (!dir.kids.has(fold(cand))) {
          dir.next.set(key, n + 1);
          return take(cand);
        }
      }
      dir.next.set(key, end);
    }
  }
}
