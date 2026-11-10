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
