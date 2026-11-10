// Fix round 2: orphan cleanup, directory-name collisions, size guard, 255-byte names, overlapping writes.
import { describe, expect, it } from 'vitest';
import { FsaDirTarget } from './fsa';
import { FakeDirHandle, FakeFileHandle } from './testing/fakeFs';

/** The protected fake does not model a directory shadowing a file name; add it locally. */
class DirAwareDir extends FakeDirHandle {
  override getFileHandle(name: string, o?: { create?: boolean }): Promise<FakeFileHandle> {
    if (this.dirs.has(name)) return Promise.reject(new DOMException('is a directory', 'TypeMismatchError'));
    return super.getFileHandle(name, o);
  }
}

describe('openFile fix round 2', () => {
  it('createWritable rejects -> created empty entry removed, nothing else touched', async () => {
    const root = new FakeDirHandle('root');
    root.files.set('keep.txt', new FakeFileHandle('keep.txt'));
    const get = root.getFileHandle.bind(root);
    root.getFileHandle = async (name, o) => {
      const f = await get(name, o);
      if (name === 'a.txt')
        f.createWritable = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
      return f;
    };
    await expect(new FsaDirTarget(root).openFile(['a.txt'])).rejects.toMatchObject({ code: 'permission' });
    expect(root.removed).toEqual(['a.txt']);
    expect([...root.files.keys()]).toEqual(['keep.txt']);
  });

  it('a directory named x makes file x become "x (1)"', async () => {
    const root = new DirAwareDir('root');
    await root.getDirectoryHandle('x', { create: true });
    await new FsaDirTarget(root).openFile(['x']);
    expect([...root.files.keys()]).toEqual(['x (1)']);
  });

  it('a non-empty file appearing at create time is treated as taken', async () => {
    const root = new FakeDirHandle('root');
    const orig = root.getFileHandle.bind(root);
    root.getFileHandle = (name, o) => {
      if (o?.create && name === 'r.bin') {
        const f = new FakeFileHandle(name);
        f.content = new Uint8Array(3);
        root.files.set(name, f);
        return Promise.resolve(f);
      }
      return orig(name, o);
    };
    const s = await new FsaDirTarget(root).openFile(['r.bin']);
    expect([...root.files.keys()].sort()).toEqual(['r (1).bin', 'r.bin']);
    expect(root.files.get('r.bin')!.writables).toHaveLength(0);
    await s.abort();
  });

  it('long names stay within 255 UTF-8 bytes, also with suffix and prefix', async () => {
    const root = new FakeDirHandle('root');
    const name = 'é'.repeat(127) + '.txt'; // 254 + 4 bytes
    const t = new FsaDirTarget(root);
    await t.openFile([name]);
    await t.openFile([name]);
    for (const k of root.files.keys()) expect(new TextEncoder().encode(k).length).toBeLessThanOrEqual(255);
    expect(root.files.size).toBe(2);
  });

  it('an overlapping write fails bad_offset', async () => {
    const root = new FakeDirHandle('root');
    const s = await new FsaDirTarget(root).openFile(['o.bin']);
    const b = new Uint8Array(2);
    const first = s.write(0, b);
    await expect(s.write(0, b)).rejects.toMatchObject({ code: 'bad_offset' });
    await first;
  });
});
