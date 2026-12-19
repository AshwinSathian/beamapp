// FIX-WEBKIT-E2E: a top-level file entry that cannot be read falls back to the item's getAsFile(); nested ones
// stay unreadable (there is no File for them).
import { describe, expect, it } from 'vitest';
import { readDropped } from './dropEntries';

const broken = (name: string) =>
  ({
    isFile: true,
    isDirectory: false,
    name,
    file: (_ok: (f: File) => void, fail: (e: Error) => void) => {
      fail(new Error('NotReadableError'));
    },
  }) as unknown as FileSystemEntry;

describe('readDropped direct fallback', () => {
  it('uses getAsFile() for an unreadable top-level file entry', async () => {
    const e = broken('a.txt');
    const f = new File(['x'], 'a.txt');
    const r = await readDropped({ entries: [e], files: [], direct: new Map([[e, f]]) }, { limit: 10 });
    expect(r.files).toEqual([{ file: f, path: 'a.txt' }]);
    expect(r.unreadable).toEqual([]);
  });

  it('without a fallback the file is still reported, never dropped', async () => {
    const r = await readDropped({ entries: [broken('b.txt')], files: [] }, { limit: 10 });
    expect(r.unreadable).toEqual(['b.txt']);
  });

  it('a nested unreadable file has no fallback', async () => {
    const inner = broken('c.txt');
    const dir = {
      isFile: false,
      isDirectory: true,
      name: 'D',
      createReader: () => {
        let done = false;
        return {
          readEntries: (ok: (es: FileSystemEntry[]) => void) => {
            ok(done ? [] : [inner]);
            done = true;
          },
        };
      },
    } as unknown as FileSystemEntry;
    const r = await readDropped(
      { entries: [dir], files: [], direct: new Map([[inner, new File(['z'], 'c.txt')]]) },
      { limit: 10 },
    );
    expect(r.unreadable).toEqual(['D/c.txt']);
  });
});
