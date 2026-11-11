import { describe, expect, it } from 'vitest';
import { cssMs } from './cssTime';

describe('cssMs', () => {
  it('parses ms and s', () => {
    expect(cssMs('160ms', 1)).toBe(160);
    expect(cssMs(' 2.4s ', 1)).toBe(2400);
    expect(cssMs('.5s', 1)).toBe(500);
  });
  it('keeps a real zero', () => expect(cssMs('0ms', 160)).toBe(0));
  it('falls back only when absent or unparsable', () => {
    expect(cssMs('', 2400)).toBe(2400);
    expect(cssMs('soon', 2400)).toBe(2400);
  });
});
