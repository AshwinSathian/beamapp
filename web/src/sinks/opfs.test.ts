// SINK-OPFS: OpfsFileSink over a fake OPFS (sinks.md 1b).
import { describe, expect, it } from 'vitest';
import { OpfsFileSink } from './opfs';
import { OPFS_NAME_PREFIX } from './opfsStore';
import { opfsRig, bytes } from './testing/opfsHarness';
import { SinkError } from '../engine/errors';

const open = (r: ReturnType<typeof opfsRig>, size: number) =>
  OpfsFileSink.open({ port: r.port, root: r.dir, size });
const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof SinkError ? e.code : 'other';
  }
  return 'none';
};
const read = async (f: Blob) => new Uint8Array(await f.arrayBuffer());

describe('OpfsFileSink', () => {
  it('writes contiguous chunks and stages the exact bytes', async () => {
    const r = opfsRig();
    const a = bytes(1000, 1);
    const b = bytes(500, 2);
    const want = Uint8Array.from([...a, ...b]); // write() transfers a and b
    const s = await open(r, 1500);
    await s.write(0, a);
    await s.write(1000, b);
    await s.close();
    const f = await s.staged!.file();
    expect(await read(f)).toEqual(want);
    expect([...r.dir.files.keys()].every((k) => k.startsWith(OPFS_NAME_PREFIX))).toBe(true);
    expect(r.dir.files.size).toBe(1);
  });

  it('uses a random name that carries no file name', async () => {
    const r = opfsRig();
    const s1 = await open(r, 1);
    const s2 = await open(r, 1).catch(() => null); // second concurrent begin on the same store is refused
    expect(s2).toBeNull();
    expect([...r.dir.files.keys()][0]).toMatch(/^beam-[A-Za-z0-9_-]{22}$/);
    await s1.abort();
  });

  it.each([
    ['gap', 5],
    ['overlap', 3],
    ['backwards', 0],
  ])('rejects %s with bad_offset and removes the file', async (_n, at) => {
    const r = opfsRig();
    const s = await open(r, 100);
    await s.write(0, bytes(4));
    expect(await code(s.write(at, bytes(4)))).toBe('bad_offset');
    expect(r.dir.files.size).toBe(0);
    expect(await code(s.write(4, bytes(1)))).toBe('write_failed'); // dead after an error
  });

  it('close with fewer bytes than declared is size_mismatch and removes the file', async () => {
    const r = opfsRig();
    const s = await open(r, 10);
    await s.write(0, bytes(9));
    expect(await code(s.close())).toBe('size_mismatch');
    expect(r.dir.files.size).toBe(0);
  });

  it('abort removes the file and is idempotent', async () => {
    const r = opfsRig();
    const s = await open(r, 10);
    await s.write(0, bytes(5));
    await s.abort();
    await s.abort();
    expect(r.dir.files.size).toBe(0);
    expect(await code(s.write(5, bytes(1)))).toBe('write_failed');
  });

  it('abort after close leaves the staged file alone', async () => {
    const r = opfsRig();
    const s = await open(r, 3);
    await s.write(0, bytes(3));
    await s.close();
    await s.abort();
    expect(r.dir.files.size).toBe(1);
  });

  it('discard removes the staged file, idempotent', async () => {
    const r = opfsRig();
    const s = await open(r, 3);
    await s.write(0, bytes(3));
    await s.close();
    await s.staged!.discard();
    await s.staged!.discard();
    expect(r.dir.files.size).toBe(0);
    expect(await code(s.staged!.file())).toBe('write_failed');
  });

  it('QuotaExceededError mid-write is disk_full and the file is removed', async () => {
    const r = opfsRig();
    r.dir.quota = 10;
    const s = await open(r, 100);
    await s.write(0, bytes(8));
    expect(await code(s.write(8, bytes(8)))).toBe('disk_full');
    expect(r.dir.files.size).toBe(0);
  });

  it('a sync handle that cannot be created maps NotAllowedError to permission and UnknownError to write_failed', async () => {
    for (const [name, want] of [
      ['NotAllowedError', 'permission'],
      ['UnknownError', 'write_failed'],
    ] as const) {
      const r = opfsRig();
      r.dir.failCreateHandle = name;
      expect(await code(open(r, 1))).toBe(want);
      expect(r.dir.files.size).toBe(0);
    }
  });

  it('a short write is write_failed, never retried', async () => {
    const r = opfsRig();
    r.dir.shortWrite = true;
    const s = await open(r, 10);
    expect(await code(s.write(0, bytes(4)))).toBe('write_failed');
    expect(r.dir.files.size).toBe(0);
  });

  it('a quota error on create sweeps once and retries once', async () => {
    const r = opfsRig();
    r.dir.failCreateOnce = 'QuotaExceededError';
    const s = await open(r, 1);
    await s.write(0, bytes(1));
    await s.close();
    expect(r.dir.files.size).toBe(1);
  });

  it('a second quota error on create is disk_full', async () => {
    const r = opfsRig();
    const orig = r.dir.getFileHandle.bind(r.dir);
    r.dir.getFileHandle = (n, o) =>
      o?.create ? Promise.reject(Object.assign(new Error('q'), { name: 'QuotaExceededError' })) : orig(n, o);
    expect(await code(open(r, 1))).toBe('disk_full');
  });

  it('transfers the buffer, copies a view into a larger buffer', async () => {
    const r = opfsRig();
    const big = bytes(100);
    const view = big.subarray(10, 20);
    const s = await open(r, 10);
    await s.write(0, view);
    expect(big.buffer.byteLength).toBe(100); // caller's buffer not detached
    await s.close();
    expect(await read(await s.staged!.file())).toEqual(big.slice(10, 20));
  });

  it('zero-length file stages as empty', async () => {
    const r = opfsRig();
    const s = await open(r, 0);
    await s.close();
    expect((await s.staged!.file()).size).toBe(0);
  });
});

describe('abort while finish is in flight', () => {
  it('removes the finished file and fails the close', async () => {
    const r = opfsRig();
    const s = await open(r, 3);
    await s.write(0, bytes(3));
    const closing = s.close();
    const aborting = s.abort(); // the engine's abortSink while close() is awaiting the worker
    expect(await code(closing)).toBe('write_failed');
    await aborting;
    expect(r.dir.files.size).toBe(0);
    expect(s.staged).toBeNull();
  });
});

describe('worker dies mid-transfer', () => {
  it('removes the partial file through the page and frees the lock and the worker', async () => {
    const r = opfsRig();
    let disposed = 0;
    const port = r.port;
    const post = port.postMessage.bind(port);
    port.postMessage = (m: unknown, t?: Transferable[]) => {
      if ((m as { t?: string }).t === 'write' && (m as { offset: number }).offset > 0) {
        queueMicrotask(() => port.onmessage?.({ data: { t: 'err', code: 'write_failed' } })); // synthetic reply of a dead worker
        return;
      }
      post(m, t);
    };
    const s = await OpfsFileSink.open({
      port,
      root: r.dir,
      size: 10,
      lock: r.lock,
      dispose: () => disposed++,
    });
    await s.write(0, bytes(4));
    expect(r.dir.files.size).toBe(1);
    expect(await code(s.write(4, bytes(4)))).toBe('write_failed');
    expect(r.dir.files.size).toBe(0); // the worker could not clean up: the page did
    expect(r.held.size).toBe(0);
    expect(disposed).toBe(1);
  });
});

describe('abort racing close', () => {
  it('abort settles at once and the worker is never asked after finish', async () => {
    const r = opfsRig();
    const sent: string[] = [];
    const post = r.port.postMessage.bind(r.port);
    r.port.postMessage = (m: unknown, t?: Transferable[]) => {
      sent.push((m as { t: string }).t);
      post(m, t);
    };
    const s = await open(r, 2);
    await s.write(0, bytes(2));
    const closing = s.close();
    await s.abort(); // resolves without a worker round trip
    expect(await code(closing)).toBe('write_failed');
    expect(sent.at(-1)).toBe('finish');
    expect(r.dir.files.size).toBe(0);
  });
});
