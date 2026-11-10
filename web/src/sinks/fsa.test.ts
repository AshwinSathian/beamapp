// Contract tests for fsa.ts (SINK-FSA). Rules: sinks.md 2 and the fsa.ts header.
import { describe, expect, it } from 'vitest';
import { FsaDirTarget, FsaFileSink, mapFsError } from './fsa';
import { SinkError } from '../engine/errors';
import { FakeDirHandle, FakeFileHandle } from './testing/fakeFs';

const bytes = (n: number, v = 1) => new Uint8Array(n).fill(v);

describe('mapFsError', () => {
  it.each<[unknown, string]>([
    [new DOMException('full', 'QuotaExceededError'), 'disk_full'],
    [new DOMException('no', 'NotAllowedError'), 'permission'],
    [new DOMException('no', 'SecurityError'), 'permission'],
    [Object.assign(new Error('x'), { name: 'QuotaExceededError' }), 'disk_full'],
    [new SinkError('bad_path'), 'bad_path'],
    [new DOMException('?', 'InvalidStateError'), 'write_failed'],
    [new Error('boom'), 'write_failed'],
    ['nope', 'write_failed'],
  ])('%s -> %s', (e, code) => {
    const out = mapFsError(e);
    expect(out).toBeInstanceOf(SinkError);
    expect(out.code).toBe(code);
  });
});

describe('FsaFileSink', () => {
  it('never asks for keepExistingData', async () => {
    const h = new FakeFileHandle('a.bin');
    await FsaFileSink.open(h, null);
    expect(h.createWritableCalls).toHaveLength(1);
    expect(h.createWritableCalls[0]?.keepExistingData ?? false).toBe(false);
  });

  it('writes at positions and closes', async () => {
    const h = new FakeFileHandle('a.bin');
    const s = await FsaFileSink.open(h, null);
    await s.write(0, bytes(3, 1));
    await s.write(3, bytes(2, 2));
    await s.close();
    expect(h.writables[0]!.writes).toEqual([
      { position: 0, length: 3 },
      { position: 3, length: 2 },
    ]);
    expect(Array.from(h.content)).toEqual([1, 1, 1, 2, 2]);
    expect(h.writables[0]!.state).toBe('closed');
  });

  it('rejects a non-contiguous offset without writing', async () => {
    const h = new FakeFileHandle('a.bin');
    const s = await FsaFileSink.open(h, null);
    await s.write(0, bytes(3));
    await expect(s.write(4, bytes(1))).rejects.toMatchObject({ code: 'bad_offset' });
    expect(h.writables[0]!.writes).toHaveLength(1);
  });

  it('maps a quota failure to disk_full', async () => {
    const h = new FakeFileHandle('a.bin');
    const s = await FsaFileSink.open(h, null);
    h.writables[0]!.failNextWrite = new DOMException('full', 'QuotaExceededError');
    await expect(s.write(0, bytes(1))).rejects.toMatchObject({ code: 'disk_full' });
  });

  it('abort aborts the writable and removes the partial file from its parent', async () => {
    const dir = new FakeDirHandle('root');
    const h = await dir.getFileHandle('part.bin', { create: true });
    const s = await FsaFileSink.open(h, dir);
    await s.write(0, bytes(2));
    await s.abort();
    expect(h.writables[0]!.state).toBe('aborted');
    expect(dir.removed).toEqual(['part.bin']);
  });

  it('abort without a parent only aborts and never throws', async () => {
    const h = new FakeFileHandle('a.bin');
    const s = await FsaFileSink.open(h, null);
    await expect(s.abort()).resolves.toBeUndefined();
  });
});

describe('FsaDirTarget', () => {
  it('ensureDir creates nested directories', async () => {
    const root = new FakeDirHandle('root');
    await new FsaDirTarget(root).ensureDir(['a', 'b', 'empty']);
    expect(root.dirs.get('a')?.dirs.get('b')?.dirs.has('empty')).toBe(true);
  });

  it('openFile creates parents and the file', async () => {
    const root = new FakeDirHandle('root');
    const s = await new FsaDirTarget(root).openFile(['photos', '2026', 'x.jpg']);
    await s.write(0, bytes(1));
    await s.close();
    expect(root.dirs.get('photos')?.dirs.get('2026')?.files.get('x.jpg')?.content.length).toBe(1);
  });

  it('a refused name retries once with a _ prefix', async () => {
    const root = new FakeDirHandle('root');
    root.refuse.add('desktop.ini');
    await new FsaDirTarget(root).openFile(['desktop.ini']);
    expect(root.files.has('_desktop.ini')).toBe(true);
  });

  it('a second refusal -> bad_path', async () => {
    const root = new FakeDirHandle('root');
    root.refuse.add('x.lnk');
    root.refuse.add('_x.lnk');
    await expect(new FsaDirTarget(root).openFile(['x.lnk'])).rejects.toMatchObject({ code: 'bad_path' });
  });

  it('a permission failure maps to permission', async () => {
    const root = new FakeDirHandle('root');
    root.failGetFile = new DOMException('denied', 'NotAllowedError');
    await expect(new FsaDirTarget(root).openFile(['a'])).rejects.toMatchObject({ code: 'permission' });
  });
});

describe('FsaDirTarget never touches files that already exist (sinks.md 2)', () => {
  const existing = (dir: FakeDirHandle, name: string, v: number) => {
    const f = new FakeFileHandle(name);
    f.content = bytes(4, v);
    dir.files.set(name, f);
    return f;
  };

  it('an existing name gets the next free " (n)" suffix and the original is left intact', async () => {
    const root = new FakeDirHandle('root');
    const orig = existing(root, 'Report.pdf', 7);
    const s = await new FsaDirTarget(root).openFile(['Report.pdf']);
    await s.write(0, bytes(2, 1));
    await s.close();
    expect(orig.createWritableCalls).toHaveLength(0);
    expect(Array.from(orig.content)).toEqual([7, 7, 7, 7]);
    expect(Array.from(root.files.get('Report (1).pdf')!.content)).toEqual([1, 1]);
  });

  it('skips suffixes that also exist', async () => {
    const root = new FakeDirHandle('root');
    existing(root, 'Report.pdf', 7);
    existing(root, 'Report (1).pdf', 8);
    const s = await new FsaDirTarget(root).openFile(['Report.pdf']);
    await s.close();
    expect(root.files.has('Report (2).pdf')).toBe(true);
    expect(Array.from(root.files.get('Report (1).pdf')!.content)).toEqual([8, 8, 8, 8]);
  });

  it('a name without an extension and a dotfile get the suffix at the end', async () => {
    const root = new FakeDirHandle('root');
    existing(root, 'README', 1);
    existing(root, '.env', 1);
    const t = new FsaDirTarget(root);
    await (await t.openFile(['README'])).close();
    await (await t.openFile(['.env'])).close();
    expect(root.files.has('README (1)')).toBe(true);
    expect(root.files.has('.env (1)')).toBe(true);
  });

  it('abort removes only the file this sink created, never the existing one', async () => {
    const root = new FakeDirHandle('root');
    const orig = existing(root, 'Report.pdf', 7);
    const s = await new FsaDirTarget(root).openFile(['Report.pdf']);
    await s.write(0, bytes(2, 1));
    await s.abort();
    expect(root.removed).toEqual(['Report (1).pdf']);
    expect(root.files.get('Report.pdf')).toBe(orig);
    expect(Array.from(orig.content)).toEqual([7, 7, 7, 7]);
  });

  it('existing files in nested folders are handled the same way', async () => {
    const root = new FakeDirHandle('root');
    const sub = await root.getDirectoryHandle('photos', { create: true });
    existing(sub, 'x.jpg', 3);
    await (await new FsaDirTarget(root).openFile(['photos', 'x.jpg'])).close();
    expect(sub.files.has('x (1).jpg')).toBe(true);
    expect(Array.from(sub.files.get('x.jpg')!.content)).toEqual([3, 3, 3, 3]);
  });

  it('a picker handle (no parent) aborts without removing anything', async () => {
    const h = new FakeFileHandle('chosen.bin');
    h.content = bytes(3, 9);
    const s = await FsaFileSink.open(h, null);
    await s.write(0, bytes(1, 1));
    await s.abort();
    expect(h.writables[0]!.state).toBe('aborted');
    expect(Array.from(h.content)).toEqual([9, 9, 9]);
  });
});
