import { describe, expect, it } from 'vitest';
import { copyText } from './clipboard';

describe('copyText', () => {
  it('writes and reports success', async () => {
    let got = '';
    expect(await copyText('x', { writeText: async (t) => void (got = t) })).toBe(true);
    expect(got).toBe('x');
  });
  it('reports failure when the API is missing or rejects', async () => {
    expect(await copyText('x', undefined)).toBe(false);
    expect(
      await copyText('x', {
        writeText: async () => {
          throw new Error('denied');
        },
      }),
    ).toBe(false);
  });
});
