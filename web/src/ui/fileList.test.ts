import { describe, expect, it } from 'vitest';
import { earlierText, listWindow, moreText, rowLabel, splitName, WINDOW_LEAD } from './fileList';

type S = 'idle' | 'queued' | 'active' | 'done';
const rows = (n: number, active = -1) =>
  Array.from({ length: n }, (_, i): { status: S } => ({
    status: active < 0 ? 'idle' : i < active ? 'done' : i === active ? 'active' : 'queued',
  }));

describe('splitName', () => {
  it('splits at the last dot', () => {
    expect(splitName('Apartment contract signed.pdf')).toEqual({
      stem: 'Apartment contract signed',
      ext: '.pdf',
    });
    expect(splitName('a.tar.gz')).toEqual({ stem: 'a.tar', ext: '.gz' });
  });
  it('keeps the whole name as the stem without a usable extension', () => {
    expect(splitName('README')).toEqual({ stem: 'README', ext: '' });
    expect(splitName('.gitignore')).toEqual({ stem: '.gitignore', ext: '' });
    // extension limit is 16 UTF-8 bytes including the dot: 1 + 7 * 2 = 15 fits, 1 + 8 * 2 = 17 does not
    expect(splitName('x.' + 'é'.repeat(7)).ext).toBe('.' + 'é'.repeat(7));
    expect(splitName('x.' + 'é'.repeat(8)).ext).toBe('');
  });
});

describe('listWindow', () => {
  it('shows the first max rows before sending', () => {
    expect(listWindow(rows(5000), 200)).toEqual({ start: 0, end: 200, earlier: 0, more: 4800 });
    expect(listWindow(rows(10), 200)).toEqual({ start: 0, end: 10, earlier: 0, more: 0 });
  });
  it('starts 20 rows before the active row while sending, and stays in range', () => {
    expect(listWindow(rows(5000, 1000), 200)).toEqual({
      start: 1000 - WINDOW_LEAD,
      end: 1180,
      earlier: 980,
      more: 3820,
    });
    expect(listWindow(rows(5000, 4990), 200)).toEqual({ start: 4800, end: 5000, earlier: 4800, more: 0 });
    expect(listWindow(rows(5000, 3), 200).start).toBe(0);
  });
  it('renders only the window for 100,000 rows', () => {
    const w = listWindow(rows(100_000, 50_000), 200);
    expect(w.end - w.start).toBe(200);
  });
});

describe('labels', () => {
  it('uses copy.md wording', () => {
    expect(moreText(1)).toBe('and 1 more');
    expect(earlierText(20)).toBe('20 earlier');
  });
  it('row label carries name, size, status and reason', () => {
    const r = { id: 1, name: 'a.pdf', size: 1, status: 'failed' as const, reason: 'Couldn’t be read' };
    expect(rowLabel(r, '1 B')).toBe('a.pdf, 1 B, failed, Couldn’t be read');
    expect(rowLabel({ ...r, status: 'idle' }, '1 B')).toBe('a.pdf, 1 B');
  });
});
