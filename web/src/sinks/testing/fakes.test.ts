// Self-tests for the sink test doubles.
import { describe, expect, it } from 'vitest';
import { FakeDirHandle } from './fakeFs';
import { portPair, tick } from './fakePort';

describe('fake File System Access', () => {
  it('assembles written chunks on close and supports removal', async () => {
    const root = new FakeDirHandle('root');
    const f = await root.getFileHandle('a', { create: true });
    const w = await f.createWritable();
    await w.write({ type: 'write', position: 0, data: new Uint8Array([1, 2]) });
    await w.write({ type: 'write', position: 2, data: new Uint8Array([3]) });
    await w.close();
    expect(Array.from(f.content)).toEqual([1, 2, 3]);
    expect(Array.from(new Uint8Array(await (await f.getFile()).arrayBuffer()))).toEqual([1, 2, 3]);
    await root.removeEntry('a');
    expect(root.files.has('a')).toBe(false);
  });
  it('refused names throw TypeError; missing without create throws NotFoundError', async () => {
    const root = new FakeDirHandle('root');
    root.refuse.add('desktop.ini');
    await expect(root.getFileHandle('desktop.ini', { create: true })).rejects.toBeInstanceOf(TypeError);
    await expect(root.getFileHandle('nope')).rejects.toMatchObject({ name: 'NotFoundError' });
    await expect(root.getDirectoryHandle('nope')).rejects.toMatchObject({ name: 'NotFoundError' });
  });
});

describe('portPair', () => {
  it('delivers asynchronously and in order to the other end only', async () => {
    const [a, b] = portPair();
    const got: unknown[] = [];
    b.onmessage = (e) => got.push(e.data);
    a.onmessage = () => got.push('wrong side');
    a.postMessage(1);
    a.postMessage(2);
    expect(got).toEqual([]);
    await tick();
    expect(got).toEqual([1, 2]);
  });
});

describe('portPair transfer semantics', () => {
  it('a transferred ArrayBuffer is detached in the sender and intact in the receiver', async () => {
    const [a, b] = portPair();
    const got: unknown[] = [];
    b.onmessage = (ev) => got.push(ev.data);
    const buf = new Uint8Array([1, 2, 3]).buffer;
    a.postMessage({ data: buf }, [buf]);
    expect(buf.byteLength).toBe(0);
    await tick();
    expect(Array.from(new Uint8Array((got[0] as { data: ArrayBuffer }).data))).toEqual([1, 2, 3]);
  });
});
