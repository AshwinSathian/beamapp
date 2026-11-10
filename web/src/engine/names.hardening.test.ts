// ENG-NAMES hardening (security review round 2). Spec: docs/spec/sinks.md section 5.
import { describe, expect, it } from 'vitest';
import { MAX_PATH_UNITS, PathAllocator, sanitizeSegment } from './names';

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

describe('sanitizeSegment hardening', () => {
  it('truncation cannot expose a reserved name', () => {
    const out = sanitizeSegment('CON' + ' '.repeat(300) + 'x');
    expect(RESERVED.test(out.split('.')[0] as string)).toBe(false);
    expect(out).toBe('_CON');
  });
  it('replaces lone surrogates, keeps pairs', () => {
    expect(sanitizeSegment('a\ud800b')).toBe('a�b');
    expect(sanitizeSegment('a\udc00b')).not.toBe(sanitizeSegment('a\ud800b') + 'x');
    expect(sanitizeSegment('a\ud800b')).toBe(sanitizeSegment('a\udc00b'));
    expect(sanitizeSegment('x\u{1f44b}y')).toBe('x\u{1f44b}y');
  });
  it('output is NFC after stripping', () => {
    const out = sanitizeSegment('e​\u0000́'.replace('​', ''));
    expect(out).toBe(out.normalize('NFC'));
    expect(out).toBe('é');
  });
});

describe('PathAllocator hardening', () => {
  it('truncated candidates do not end in dot/space or become reserved', () => {
    const a = new PathAllocator();
    expect(a.allocate(['d'.repeat(255), 'abc  e'], 'file').at(-1)).toBe('abc'); // 4 units left: 'abc ' stripped
    const c = new PathAllocator();
    expect(c.allocate(['d'.repeat(252), 'CONxxxx.txt'], 'file').at(-1)).toBe('_CO.txt'); // 7 units left
  });
  it('100000 identical names allocate in linear time', () => {
    const a = new PathAllocator();
    const t = Date.now();
    let last: string[] = [];
    for (let i = 0; i < 100000; i++) last = a.allocate(['x.txt'], 'file');
    expect(last).toEqual(['x (99999).txt']);
    expect(Date.now() - t).toBeLessThan(10000); // generous: guards quadratic blowup, not speed
  });
  it('reserved check ignores trailing space/dot on the base', () => {
    expect(sanitizeSegment('CON .txt')).toBe('_CON .txt');
    expect(new PathAllocator().allocate(['CON .txt'], 'file')).toEqual(['_CON .txt']);
  });
  it('20000 distinct names truncating to one stem stay unique and fast', () => {
    const a = new PathAllocator();
    const dir = 'd'.repeat(240);
    const seen = new Set<string>();
    const t = Date.now();
    for (let i = 0; i < 20000; i++) {
      const r = a.allocate([dir, `${'a'.repeat(20)}${i}.bin`], 'file');
      const p = r.join('/');
      expect(p.length).toBeLessThanOrEqual(260);
      seen.add(p.toLocaleLowerCase('und'));
    }
    expect(seen.size).toBe(20000);
    expect(Date.now() - t).toBeLessThan(20000); // quadratic was hours
  });
  it('fuzz: small budgets never duplicate or exceed limits', () => {
    let seed = 12345;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
    for (let round = 0; round < 40; round++) {
      const a = new PathAllocator();
      const dir = 'd'.repeat(225 + rnd(33));
      const seen = new Set<string>();
      for (let i = 0; i < 300; i++) {
        const name = 'AbÉ'.repeat(rnd(6)) + 'x'.repeat(1 + rnd(8)) + (rnd(2) ? `.t${rnd(3)}` : '');
        let r: string[];
        try {
          r = a.allocate([dir, name], 'file');
        } catch (e) {
          expect((e as { code?: string }).code).toBe('path_too_long');
          continue;
        }
        const p = r.join('/');
        expect(p.length).toBeLessThanOrEqual(260);
        const f = p.normalize('NFC').toLocaleLowerCase('und');
        expect(seen.has(f)).toBe(false);
        seen.add(f);
      }
    }
  });
});

describe('PathAllocator state and budget', () => {
  const code = (f: () => unknown) => {
    try {
      f();
    } catch (e) {
      return (e as { code?: string }).code;
    }
  };
  const long = ['a'.repeat(200), 'b'.repeat(200)];
  it('a failed file leaves no parents behind', () => {
    const a = new PathAllocator();
    expect(code(() => a.allocate([...long, 'f'], 'file'))).toBe('path_too_long');
    // deepest dir segment is truncated to fit (rule 5), never a 401-unit path
    expect(a.allocate(long, 'dir').join('/').length).toBeLessThanOrEqual(MAX_PATH_UNITS);
    expect(a.allocate(['a'.repeat(200)], 'dir')).toEqual(['a'.repeat(200)]);
  });
  it('existing dir entry is budget-checked', () => {
    const a = new PathAllocator();
    const p = a.allocate(['a'.repeat(200), 'b'.repeat(20), 'f'], 'file');
    expect(p.join('/').length).toBeLessThanOrEqual(MAX_PATH_UNITS);
    expect(a.allocate(['a'.repeat(200), 'b'.repeat(20)], 'dir').join('/').length).toBeLessThanOrEqual(
      MAX_PATH_UNITS,
    );
  });
  it('children follow a renamed explicit dir', () => {
    const a = new PathAllocator();
    expect(a.allocate(['x'], 'file')).toEqual(['x']);
    expect(a.allocate(['X'], 'dir')).toEqual(['X (1)']);
    expect(a.allocate(['X', 'y'], 'file')).toEqual(['X (1)', 'y']);
    expect(a.allocate(['x'], 'dir')).toEqual(['X (1)']);
  });
  it('a parent segment that is a file is bad_path (sinks.md 5 rule 4)', () => {
    const a = new PathAllocator();
    a.allocate(['x'], 'file');
    expect(code(() => a.allocate(['X', 'a'], 'file'))).toBe('bad_path');
  });
  it('a real dir with a renamed dir name does not merge with it', () => {
    const a = new PathAllocator();
    a.allocate(['x'], 'file');
    expect(a.allocate(['X'], 'dir')).toEqual(['X (1)']);
    expect(a.allocate(['X (1)', 'a'], 'file')).toEqual(['X (1) (1)', 'a']);
    const b = new PathAllocator();
    b.allocate(['x'], 'file');
    expect(b.allocate(['X (1)', 'a'], 'file')).toEqual(['X (1)', 'a']);
    expect(b.allocate(['X'], 'dir')).toEqual(['X (2)']);
  });
  it('a rejected call commits no state', () => {
    const a = new PathAllocator();
    expect(a.allocate(['r.pdf'], 'file')).toEqual(['r.pdf']);
    expect(code(() => a.allocate(['r.pdf', 'q'.repeat(250), 'z'.repeat(250)], 'file'))).toBe('bad_path');
    expect(a.allocate(['r.pdf'], 'file')).toEqual(['r (1).pdf']);
  });
  it('children of a renamed parent share one directory', () => {
    const a = new PathAllocator();
    a.allocate(['x'], 'file');
    expect(a.allocate(['X'], 'dir')).toEqual(['X (1)']);
    expect(a.allocate(['X (1)', 'y'], 'file')).toEqual(['X (1) (1)', 'y']);
    expect(a.allocate(['X (1)', 'z'], 'file')).toEqual(['X (1) (1)', 'z']);
    expect(a.allocate(['X', 'w'], 'file')).toEqual(['X (1)', 'w']);
    expect(a.allocate(['X (1) (1)', 'q'], 'file')).toEqual(['X (1) (1) (1)', 'q']);
  });
  it('children of a sanitised parent share one directory', () => {
    const a = new PathAllocator();
    expect(a.allocate(['con', 'a'], 'file')).toEqual(['_con', 'a']);
    expect(a.allocate(['con', 'b'], 'file')).toEqual(['_con', 'b']);
  });
  it('a path_too_long after the dedupe loop does not advance the counter', () => {
    const run = (withFail: boolean) => {
      const a = new PathAllocator();
      a.allocate(['x'], 'file');
      a.allocate(['X'], 'dir');
      a.allocate(['X (1) (1)'], 'file');
      if (withFail) {
        expect(code(() => a.allocate(['X (1)', 'q'.repeat(250), 'z'.repeat(250)], 'file'))).toBe(
          'path_too_long',
        );
      }
      return a.allocate(['X (1)', 'n'], 'file');
    };
    expect(run(true)).toEqual(run(false));
  });
  it('an over-long extension is not an extension when deduping', () => {
    const a = new PathAllocator();
    const name = 'a.' + 'b'.repeat(250);
    expect(a.allocate([name], 'file')).toHaveLength(1);
    expect(a.allocate([name], 'file')[0]).toBe('a.' + 'b'.repeat(249) + ' (1)');
  });
  it('empty segment list is bad_path', () => {
    expect(code(() => new PathAllocator().allocate([], 'file'))).toBe('bad_path');
  });
  it.each(['', '.', '..', 'a/b', 'a\\b', 'C:x'])('allocate rejects raw segment %j', (seg) => {
    expect(code(() => new PathAllocator().allocate([seg], 'file'))).toBe('bad_path');
  });
  it('drive prefix is rejected only on the first segment', () => {
    expect(code(() => new PathAllocator().allocate(['ok', 'C:x'], 'file'))).not.toBe('bad_path');
  });
});
