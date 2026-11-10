// Review Focus 2: a disk-full failure mid-file removes the partial entry and stops all writes.
import { describe, expect, it } from 'vitest';
import { FsaDirTarget } from './fsa';
import { FakeDirHandle } from './testing/fakeFs';

describe('disk full', () => {
  it('third write throws QuotaExceededError -> disk_full, partial removed, nothing written after', async () => {
    const root = new FakeDirHandle('root');
    const s = await new FsaDirTarget(root).openFile(['big.bin']);
    const w = root.files.get('big.bin')!.writables[0]!;
    const b = new Uint8Array(2);
    await s.write(0, b);
    await s.write(2, b);
    w.failNextWrite = new DOMException('full', 'QuotaExceededError');
    await expect(s.write(4, b)).rejects.toMatchObject({ code: 'disk_full' });
    expect(root.removed).toEqual(['big.bin']);
    expect(root.files.has('big.bin')).toBe(false);
    await expect(s.write(4, b)).rejects.toBeInstanceOf(Error);
    await expect(s.close()).rejects.toBeInstanceOf(Error);
    await s.abort();
    expect(w.writes).toHaveLength(2);
    expect(w.state).toBe('aborted');
    expect(root.removed).toEqual(['big.bin']);
  });
});
