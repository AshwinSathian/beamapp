// ENG-NAMES hardening (security review round 2). Spec: docs/spec/sinks.md section 5.
import { describe, expect, it } from 'vitest';
import { PathAllocator, sanitizeSegment } from './names';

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
    expect(Date.now() - t).toBeLessThan(2000);
  });
});
