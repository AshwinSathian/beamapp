import { describe, expect, it } from 'vitest';
import { textCount, utf8Bytes } from './textSize';

describe('text size', () => {
  it('counts UTF-8 bytes, not characters', () => {
    expect(utf8Bytes('abc')).toBe(3);
    expect(utf8Bytes('é')).toBe(2);
    expect(utf8Bytes('🦊')).toBe(4);
  });
  it('formats binary KB with one decimal and NBSP', () => {
    expect(textCount(0, 32768)).toBe('0.0 KB of 32 KB');
    expect(textCount(102, 32768)).toBe('0.1 KB of 32 KB');
    expect(textCount(32768, 32768)).toBe('32.0 KB of 32 KB');
    expect(textCount(33000, 32768)).toBe('32.2 KB of 32 KB');
  });
});
