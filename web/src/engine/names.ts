// sinks.md 5. Pure: no DOM.
import { SinkError } from './errors';
import { P } from './params';

// sinks.md 5 rules 3 and 5; not in params.json.
export const MAX_EXT_BYTES = 16;
export const MAX_PATH_UNITS = 260;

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

/** splitExt, except an extension over MAX_EXT_BYTES is not one (sinks.md 5 rule 3). */
function splitName(name: string): [string, string] {
  const [base, ext] = splitExt(name);
  return byteLen(ext) - 1 > MAX_EXT_BYTES ? [name, ''] : [base, ext];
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
  const [base, ext] = splitName(s);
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

/**
 * Sender side of protocol.md 5.1 ("sanitised again by the receiver"): the path a picked file is offered under, so
 * one awkward name cannot fail the whole transfer (audit E3). A backslash becomes '_' (legal in macOS and Linux
 * names, a separator to splitAndSanitize) and each segment gets sanitizeSegment, which also removes a 'C:' drive
 * prefix and fits maxNameBytes. Null when the path still breaks a manifest limit (bytes or depth).
 */
export function sendablePath(path: string): string | null {
  const out = path
    .normalize('NFC')
    .split('/')
    .map((seg) => sanitizeSegment(seg.replace(/\\/g, '_')))
    .join('/');
  return byteLen(out) > P.manifest.maxPathBytes || out.split('/').length > P.manifest.maxDepth ? null : out;
}

interface Node {
  name: string;
  isDir: boolean;
  renamed?: true; // dir whose allocated name differs from its original key: reachable only through the alias map
  kids: Map<string, Node>;
  alias: Map<string, Node>; // folded original dir segment -> renamed dir node, so children follow the rename
  next: Map<string, number>; // per truncated stem+ext+digit width: first suffix not yet tried
}
const fold = (s: string) => s.normalize('NFC').toLocaleLowerCase('und');
const mk = (name: string, isDir: boolean): Node => ({
  name,
  isDir,
  kids: new Map(),
  alias: new Map(),
  next: new Map(),
});

/** sinks.md 5 rules 4-5. One per transfer. */
export class PathAllocator {
  private root = mk('', true);

  /** Nothing is committed unless the whole path fits, so a failed call leaves no state. */
  allocate(segments: string[], kind: 'file' | 'dir'): string[] {
    if (segments.length === 0) throw new SinkError('bad_path');
    const pending: Array<() => void> = [];
    let dir = this.root;
    const out: string[] = [];
    segments.forEach((raw, i) => {
      // Input is already split/sanitised (splitAndSanitize). sanitizeSegment(raw) === raw is not enforced: allocate
      // itself handles reserved names and NFD input (names.test.ts:108, names.hardening.test.ts 'con').
      if (
        raw === '' ||
        raw === '.' ||
        raw === '..' ||
        /[/\\]/.test(raw) ||
        (i === 0 && /^[A-Za-z]:/.test(raw))
      ) {
        throw new SinkError('bad_path');
      }
      const isLast = i === segments.length - 1;
      const asDir = !isLast || kind === 'dir';
      const seg = raw.normalize('NFC');
      const key = fold(seg);
      const kid = dir.kids.get(key);
      const hit = asDir ? (dir.alias.get(key) ?? (kid?.renamed ? undefined : kid)) : undefined;
      const prefix = out.length ? out.join('/').length + 1 : 0;
      if (hit?.isDir) {
        if (prefix + hit.name.length > MAX_PATH_UNITS) throw new SinkError('path_too_long');
        out.push(hit.name);
        dir = hit;
        return;
      }
      const [base, ext] = splitName(seg);
      const budget = (suffix: string) =>
        build(base, suffix, ext, P.manifest.maxNameBytes, MAX_PATH_UNITS - prefix);
      const parent = dir;
      const plain = budget('');
      if (plain === null) throw new SinkError('path_too_long');
      const node = mk('', asDir);
      // sinks.md 5 rule 4: a parent segment may not land on a file (Q14); parents colliding with a renamed dir are deduped (Q15).
      if (!isLast && parent.kids.get(fold(plain)) && !parent.kids.get(fold(plain))?.isDir) {
        throw new SinkError('bad_path');
      }
      const take = (cand: string) => {
        node.name = cand;
        pending.push(() => {
          parent.kids.set(fold(cand), node);
          // Any dir segment renamed (by dedupe or sanitising) is aliased so later children follow it instead of splitting.
          if (asDir && fold(cand) !== key) {
            node.renamed = true;
            parent.alias.set(key, node);
          }
        });
        out.push(cand);
        dir = node;
      };
      if (!parent.kids.has(fold(plain))) {
        take(plain);
        return;
      }
      // The counter is keyed by the truncated stem + ext + digit width (what actually yields the candidate), so distinct
      // originals that truncate to the same stem share it. Uniqueness never depends on it: kids.has stays authoritative.
      for (let d = 1; ; d++) {
        const probe = budget(` (${'0'.repeat(d)})`);
        if (probe === null) throw new SinkError('path_too_long');
        const k = fold(probe);
        const end = 10 ** d;
        for (let n = Math.max(parent.next.get(k) ?? 0, end / 10); n < end; n++) {
          const cand = budget(` (${n})`);
          if (cand === null) throw new SinkError('path_too_long');
          if (!parent.kids.has(fold(cand))) {
            pending.push(() => parent.next.set(k, n + 1));
            take(cand);
            return;
          }
        }
        pending.push(() => parent.next.set(k, end));
      }
    });
    for (const f of pending) f();
    return out;
  }
}

/**
 * Sender side of sinks.md 5 rules 4-5: which offered paths would make the receiver refuse the whole manifest
 * (a file and a parent folder that fold to the same name, or a folder path over MAX_PATH_UNITS). It runs the
 * receiver's own allocation over the manifest order (files, then dirs); a refused allocation commits nothing, so
 * leaving those entries out gives the receiver exactly the same result for the rest. A file whose path is too long
 * is not listed: the receiver fails it alone.
 */
export function refusedPaths(
  files: readonly string[],
  dirs: readonly string[],
): { files: number[]; dirs: number[] } {
  const alloc = new PathAllocator();
  const out = { files: [] as number[], dirs: [] as number[] };
  const place = (path: string, kind: 'file' | 'dir'): boolean => {
    try {
      alloc.allocate(splitAndSanitize(path), kind);
      return true;
    } catch (e) {
      return e instanceof SinkError && e.code === 'path_too_long' && kind === 'file';
    }
  };
  files.forEach((p, i) => {
    if (!place(p, 'file')) out.files.push(i);
  });
  dirs.forEach((p, i) => {
    if (!place(p, 'dir')) out.dirs.push(i);
  });
  return out;
}
