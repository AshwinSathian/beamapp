// SINK-OPFS: orphan sweep and the per-file lock that keeps one tab from deleting another tab's file (sinks.md 1b).
import { describe, expect, it } from 'vitest';
import { OpfsFileSink } from './opfs';
import { opfsRig, bytes } from './testing/opfsHarness';
import { FakeOpfsFile } from './testing/opfsFake';

describe('orphan sweep', () => {
  it('opening a sink removes unlocked beam- leftovers and nothing else', async () => {
    const r = opfsRig();
    r.dir.files.set('beam-orphan1', new FakeOpfsFile(r.dir));
    r.dir.files.set('beam-orphan2', new FakeOpfsFile(r.dir));
    r.dir.files.set('unrelated.txt', new FakeOpfsFile(r.dir));
    const s = await OpfsFileSink.open({ port: r.port, root: r.dir, size: 1, lock: r.lock });
    expect([...r.dir.files.keys()].filter((k) => k.startsWith('beam-orphan'))).toEqual([]);
    expect(r.dir.files.has('unrelated.txt')).toBe(true);
    await s.abort();
  });

  it('never touches a file another tab holds, even mid-write', async () => {
    const tabA = opfsRig();
    const a = await OpfsFileSink.open({ port: tabA.port, root: tabA.dir, size: 4, lock: tabA.lock });
    await a.write(0, bytes(2));
    const tabB = opfsRig({ dir: tabA.dir, held: tabA.held }); // a second tab: same directory, same locks
    const b = await OpfsFileSink.open({ port: tabB.port, root: tabB.dir, size: 1, lock: tabB.lock });
    expect(tabA.dir.files.size).toBe(2); // A's file survived B's sweep
    await a.write(2, bytes(2));
    await a.close();
    expect((await a.staged!.file()).size).toBe(4);
    await b.abort();
  });

  it('a crashed tab (lock gone) leaves a file the next sweep removes', async () => {
    const r = opfsRig();
    const s = await OpfsFileSink.open({ port: r.port, root: r.dir, size: 4, lock: r.lock });
    await s.write(0, bytes(2));
    r.held.clear(); // the browser released the crashed tab's lock
    const t = opfsRig({ dir: r.dir, held: r.held });
    const s2 = await OpfsFileSink.open({ port: t.port, root: t.dir, size: 1, lock: t.lock });
    expect(r.dir.files.size).toBe(1); // only s2's file remains
    await s2.abort();
  });

  it('the lock is released after abort, error, and discard, never before the file is gone', async () => {
    const r = opfsRig();
    const a = await OpfsFileSink.open({ port: r.port, root: r.dir, size: 1, lock: r.lock });
    expect(r.held.size).toBe(1);
    await a.abort();
    expect(r.held.size).toBe(0);
    const b = await OpfsFileSink.open({ port: r.port, root: r.dir, size: 1, lock: r.lock });
    await b.write(0, bytes(1));
    await b.close();
    expect(r.held.size).toBe(1); // staged: still held
    await b.staged!.discard();
    expect(r.held.size).toBe(0);
    const c = await OpfsFileSink.open({ port: r.port, root: r.dir, size: 5, lock: r.lock });
    r.dir.quota = 0;
    await c.write(0, bytes(1)).catch(() => undefined);
    expect(r.held.size).toBe(0);
  });
});
