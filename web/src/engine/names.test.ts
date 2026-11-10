// ENG-NAMES. Spec: docs/spec/sinks.md section 5 (authoritative). Rules as tested:
//  1. splitAndSanitize splits on '/'. SinkError('bad_path') for: empty path, leading '/', a '..' or '.' segment,
//     a segment containing '\', a first segment starting with a drive letter like 'C:'.
//  2. sanitizeSegment: NFC normalise; remove C0 (U+0000-U+001F) and C1 (U+0080-U+009F) controls and the bidi
//     controls U+202A-U+202E and U+2066-U+2069; replace each of < > : " | ? * with '_'; strip trailing dots and
//     spaces; if the base name (text before the first '.') case-insensitively equals CON PRN AUX NUL COM1-COM9
//     LPT1-LPT9, prefix '_'; if empty, '_'.
//  3. Truncate to 255 UTF-8 bytes without splitting a code point; keep the extension (text after the last '.')
//     when it is at most 16 bytes, shortening the base instead.
//  4. PathAllocator dedupes per directory on NFC + toLocaleLowerCase('und'): 2nd 'Report.pdf' -> 'Report (1).pdf',
//     3rd -> 'Report (2).pdf'. A file and a directory with the same folded name collide.
//     Parent directory segments are shared, not deduped: 'Photos/b.jpg' after 'photos/a.jpg' lands in 'photos'.
//  5. Full path (segments joined with '/') longer than 260 characters: shorten the last segment's base name;
//     if that cannot fit, SinkError('path_too_long').
import { describe, expect, it } from 'vitest';
import { SinkError } from './errors';
import { PathAllocator, sanitizeSegment, splitAndSanitize } from './names';

const bytes = (s: string) => Buffer.byteLength(s, 'utf8');
function sinkCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(SinkError);
    return (e as SinkError).code;
  }
  return undefined;
}

describe('sanitizeSegment', () => {
  it.each([
    ['NFD to NFC', 'cafe\u0301.txt', 'caf\u00e9.txt'],
    ['C0 and C1 controls removed', 'a\u0000b\u001fc\u0085d\u009fe', 'abcde'],
    ['DEL removed', 'a\u007fb', 'ab'],
    ['RLO removed', 'evil\u202etxt.exe', 'eviltxt.exe'],
    ['all bidi controls removed', '\u202aa\u202bb\u202cc\u202dd\u2066e\u2067f\u2068g\u2069h', 'abcdefgh'],
    ['forbidden characters', 'a<b>c:d"e|f?g*h', 'a_b_c_d_e_f_g_h'],
    ['trailing dots and spaces', 'name. . ', 'name'],
    ['trailing dot after extension', 'a.txt.', 'a.txt'],
    ['reserved CON', 'CON', '_CON'],
    ['reserved lowercase with extension', 'con.txt', '_con.txt'],
    ['reserved COM1 with double extension', 'Com1.tar.gz', '_Com1.tar.gz'],
    ['reserved after trailing-space strip', 'NUL ', '_NUL'],
    ['reserved lpt9', 'lpt9', '_lpt9'],
    ['COM10 is not reserved', 'COM10', 'COM10'],
    ['CONSOLE is not reserved', 'CONSOLE', 'CONSOLE'],
    ['empty', '', '_'],
    ['only dots', '...', '_'],
    ['only a bidi control', '\u202e', '_'],
    ['ordinary name untouched', 'Résumé (final) [v2].pdf', 'Résumé (final) [v2].pdf'],
  ])('%s', (_n, input, want) => {
    expect(sanitizeSegment(input)).toBe(want);
  });

  it('caps at 255 UTF-8 bytes', () => {
    expect(sanitizeSegment('a'.repeat(300))).toBe('a'.repeat(255));
  });
  it('keeps a short extension when truncating', () => {
    const out = sanitizeSegment('a'.repeat(300) + '.txt');
    expect(out).toBe('a'.repeat(251) + '.txt');
    expect(bytes(out)).toBe(255);
  });
  it('does not keep an extension longer than 16 bytes', () => {
    const out = sanitizeSegment('a'.repeat(300) + '.' + 'b'.repeat(20));
    expect(out).toBe('a'.repeat(255));
  });
  it('never splits a code point', () => {
    expect(sanitizeSegment('é'.repeat(200))).toBe('é'.repeat(127));
    expect(sanitizeSegment('👋'.repeat(100))).toBe('👋'.repeat(63));
    const withExt = sanitizeSegment('é'.repeat(200) + '.pdf');
    expect(withExt).toBe('é'.repeat(125) + '.pdf');
    expect(bytes(withExt)).toBeLessThanOrEqual(255);
  });
});

describe('splitAndSanitize', () => {
  it('splits and sanitises each segment', () => {
    expect(splitAndSanitize('photos/a.jpg')).toEqual(['photos', 'a.jpg']);
    expect(splitAndSanitize('a/b:c/CON')).toEqual(['a', 'b_c', '_CON']);
  });
  it.each(['', '/etc/passwd', 'a/../b', '..', './a', 'a/./b', 'a\\b', 'dir/x\\y', 'C:/x', 'c:', 'C:foo/bar'])(
    'rejects %j with bad_path',
    (p) => {
      expect(sinkCode(() => splitAndSanitize(p))).toBe('bad_path');
    },
  );
});

describe('PathAllocator', () => {
  it('numbers duplicates before the extension', () => {
    const a = new PathAllocator();
    expect(a.allocate(['Report.pdf'], 'file')).toEqual(['Report.pdf']);
    expect(a.allocate(['Report.pdf'], 'file')).toEqual(['Report (1).pdf']);
    expect(a.allocate(['Report.pdf'], 'file')).toEqual(['Report (2).pdf']);
  });
  it('skips a suffix that another file in the transfer already uses', () => {
    const a = new PathAllocator();
    expect(a.allocate(['Report (1).pdf'], 'file')).toEqual(['Report (1).pdf']);
    expect(a.allocate(['Report.pdf'], 'file')).toEqual(['Report.pdf']);
    expect(a.allocate(['Report.pdf'], 'file')).toEqual(['Report (2).pdf']);
    expect(a.allocate(['report (2).PDF'], 'file')).toEqual(['report (2) (1).PDF']);
  });
  it('folds case and Unicode normalisation', () => {
    const a = new PathAllocator();
    expect(a.allocate(['readme'], 'file')).toEqual(['readme']);
    expect(a.allocate(['README'], 'file')).toEqual(['README (1)']);
    expect(a.allocate(['caf\u00e9.txt'], 'file')).toEqual(['caf\u00e9.txt']);
    expect(a.allocate(['cafe\u0301.txt'], 'file')).toEqual(['caf\u00e9 (1).txt']);
  });
  it('a file and a directory with the same folded name collide', () => {
    const a = new PathAllocator();
    expect(a.allocate(['photos'], 'dir')).toEqual(['photos']);
    expect(a.allocate(['Photos'], 'file')).toEqual(['Photos (1)']);
  });
  it('same name in different directories does not collide', () => {
    const a = new PathAllocator();
    expect(a.allocate(['a', 'x.txt'], 'file')).toEqual(['a', 'x.txt']);
    expect(a.allocate(['b', 'x.txt'], 'file')).toEqual(['b', 'x.txt']);
  });
  it('parent directories are shared case-insensitively, keeping the first spelling', () => {
    const a = new PathAllocator();
    expect(a.allocate(['photos', 'a.jpg'], 'file')).toEqual(['photos', 'a.jpg']);
    expect(a.allocate(['Photos', 'b.jpg'], 'file')).toEqual(['photos', 'b.jpg']);
    expect(a.allocate(['PHOTOS', 'A.JPG'], 'file')).toEqual(['photos', 'A (1).JPG']);
  });
  it('shortens the last segment to fit 260 characters', () => {
    const a = new PathAllocator();
    const out = a.allocate(['d'.repeat(200), 'f'.repeat(100) + '.txt'], 'file');
    expect(out).toEqual(['d'.repeat(200), 'f'.repeat(55) + '.txt']);
    expect(out.join('/').length).toBe(260);
  });
  it('path_too_long when parents alone exceed the limit', () => {
    const a = new PathAllocator();
    expect(sinkCode(() => a.allocate(['a'.repeat(200), 'b'.repeat(100), 'c.txt'], 'file'))).toBe(
      'path_too_long',
    );
  });
});
