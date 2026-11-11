import { describe, expect, it } from 'vitest';
import { readDropped, type Dropped } from './dropEntries';

// Structural fakes of FileSystemEntry. readEntries hands out 2 at a time, like a browser's batches.
const file = (name: string): FileSystemEntry =>
  ({
    isFile: true,
    isDirectory: false,
    name,
    file: (ok: (f: File) => void) => ok({ name } as File),
  }) as never;
const dir = (name: string, kids: FileSystemEntry[]): FileSystemEntry =>
  ({
    isFile: false,
    isDirectory: true,
    name,
    createReader() {
      let i = 0;
      return {
        readEntries(ok: (e: FileSystemEntry[]) => void) {
          ok(kids.slice(i, i + 2));
          i += 2;
        },
      };
    },
  }) as never;

describe('readDropped', () => {
  it('walks nested directories with repeated readEntries and keeps relative paths', async () => {
    const d: Dropped = {
      entries: [
        dir('Photos', [file('a'), file('b'), file('c'), dir('Alfama', [file('d')]), dir('Empty', [])]),
      ],
      files: [{ name: 'loose.txt' } as File],
    };
    const counts: number[] = [];
    const r = await readDropped(d, { limit: 100, onCount: (n) => counts.push(n) });
    expect(r.files.map((f) => f.path)).toEqual([
      'loose.txt',
      'Photos/a',
      'Photos/b',
      'Photos/c',
      'Photos/Alfama/d',
    ]);
    expect(r.emptyDirs).toEqual(['Photos/Empty']);
    expect(r.truncated).toBe(false);
    expect(counts.at(-1)).toBe(8);
  });
  it('stops at the limit and reports truncation', async () => {
    const kids = Array.from({ length: 50 }, (_, i) => file(`f${i}`));
    const r = await readDropped({ entries: [dir('big', kids)], files: [] }, { limit: 10 });
    expect(r.truncated).toBe(true);
    expect(r.files.length).toBeLessThanOrEqual(10);
  });

  it('keeps unreadable files and folders as unreadable paths instead of dropping them', async () => {
    const bad = {
      isFile: true,
      isDirectory: false,
      name: 'nope.txt',
      file: (_ok: unknown, err: (e: Error) => void) => err(new Error('x')),
    } as never as FileSystemEntry;
    const locked = {
      isFile: false,
      isDirectory: true,
      name: 'Locked',
      createReader: () => ({ readEntries: (_ok: unknown, err: (e: Error) => void) => err(new Error('x')) }),
    } as never as FileSystemEntry;
    const r = await readDropped(
      { entries: [dir('D', [bad, file('ok')]), locked], files: [] },
      { limit: 100 },
    );
    expect(r.files.map((f) => f.path)).toEqual(['D/ok']);
    expect(r.unreadable).toEqual(['D/nope.txt', 'Locked']);
  });
});
