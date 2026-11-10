// Self-tests for the harness. These must pass before any engine code exists.
import { describe, expect, it } from 'vitest';
import {
  FakeClock,
  MemoryFileSink,
  MemorySourceFile,
  channelPair,
  installNonceSpy,
  patternBytes,
  settle,
  waitFor,
} from './loopback';

// Byte 1 is the frame type (protocol.md 4): 1 = DATA, 2 = CTRL. Faults that depend on it read it there.
const f = (n: number) => new Uint8Array([n, 1]);
const ctrl = (n: number) => new Uint8Array([n, 2]);

describe('channelPair', () => {
  it('delivers in order on a microtask and tracks bufferedAmount', async () => {
    const p = channelPair();
    const got: number[] = [];
    p.b.onFrame((x) => got.push(x[0]!));
    p.a.send(f(1));
    p.a.send(f(2));
    expect(p.a.bufferedAmount).toBe(4);
    await waitFor(() => got.length === 2);
    expect(got).toEqual([1, 2]);
    expect(p.a.bufferedAmount).toBe(0);
  });

  it('duplicates, reorders and corrupts a->b frames by send ordinal', async () => {
    const p = channelPair({ duplicate: [0], reorder: [1], corrupt: [{ ordinal: 3, byte: 0 }] });
    const got: number[] = [];
    p.b.onFrame((x) => got.push(x[0]!));
    for (const n of [10, 11, 12, 13]) p.a.send(f(n));
    await waitFor(() => got.length === 5);
    expect(got).toEqual([10, 10, 12, 11, 13 ^ 1]);
  });

  it('reorders at send time even when the sender awaits between sends', async () => {
    const p = channelPair({ reorder: [1] });
    const got: number[] = [];
    p.b.onFrame((x) => got.push(x[0]!));
    for (const n of [10, 11, 12, 13]) {
      p.a.send(f(n));
      await new Promise((r) => setImmediate(r));
    }
    await waitFor(() => got.length === 4);
    expect(got).toEqual([10, 12, 11, 13]);
  });

  it('never duplicates CTRL frames (a duplicate would be a seq replay)', async () => {
    const p = channelPair({ duplicate: [0, 1] });
    const got: number[] = [];
    p.b.onFrame((x) => got.push(x[0]!));
    p.a.send(ctrl(1));
    p.a.send(f(2));
    await waitFor(() => got.length === 3);
    await settle(() => got.length, 20);
    expect(got).toEqual([1, 2, 2]);
    expect(p.a.bufferedAmount).toBe(0);
  });

  it('close() is graceful: queued frames are delivered before both ends close', async () => {
    const p = channelPair();
    const got: number[] = [];
    let closes = 0;
    p.b.onFrame((x) => got.push(x[0]!));
    p.b.onClose(() => closes++);
    p.a.send(f(1));
    p.a.send(f(2));
    p.a.close();
    await waitFor(() => closes === 1);
    expect(got).toEqual([1, 2]);
  });

  it('drops the connection after N delivered frames and fires onClose on both ends', async () => {
    const p = channelPair({ dropAfterFrames: 2 });
    const got: number[] = [];
    let closes = 0;
    p.b.onFrame((x) => got.push(x[0]!));
    p.a.onClose(() => closes++);
    p.b.onClose(() => closes++);
    for (const n of [1, 2, 3]) p.a.send(f(n));
    await waitFor(() => closes === 2);
    expect(got).toEqual([1, 2]);
    expect(() => p.a.send(f(4))).toThrow();
  });

  it('truncates silently: stays open, delivers nothing more', async () => {
    const p = channelPair({ truncateAfterFrames: 1 });
    const got: number[] = [];
    p.b.onFrame((x) => got.push(x[0]!));
    for (const n of [1, 2, 3]) p.a.send(f(n));
    await settle(() => got.length, 30);
    expect(got).toEqual([1]);
    expect(p.closed).toBe(false);
  });

  it('manual mode holds frames until flush, then fires drain', async () => {
    const p = channelPair({ manual: true });
    let drains = 0;
    const got: number[] = [];
    p.a.onDrain(() => drains++);
    p.b.onFrame((x) => got.push(x[0]!));
    p.a.send(f(1));
    await settle(() => got.length, 20);
    expect(got).toEqual([]);
    p.flush();
    expect(got).toEqual([1]);
    expect(drains).toBeGreaterThan(0);
  });
});

describe('FakeClock', () => {
  it('runs timers in time order, including nested ones', () => {
    const c = new FakeClock();
    const log: string[] = [];
    c.setTimeout(() => log.push('b'), 20);
    c.setTimeout(() => {
      log.push('a');
      c.setTimeout(() => log.push('c'), 15);
    }, 10);
    const h = c.setTimeout(() => log.push('never'), 5);
    c.clearTimeout(h);
    c.advance(30);
    expect(log).toEqual(['a', 'b', 'c']);
    expect(c.now()).toBe(30);
  });
});

describe('MemorySourceFile', () => {
  it('reads, mutates after N reads, and fails reads at an offset', async () => {
    const s = new MemorySourceFile(0, patternBytes(100, 1), { mutateAfterReads: 1 });
    const first = await s.read(0, 10);
    expect(first).toEqual(patternBytes(100, 1).slice(0, 10));
    expect((await s.stat()).lastModified).toBe(s.lastModified + 1);
    expect(s.original()).toEqual(patternBytes(100, 1));
    const bad = new MemorySourceFile(1, patternBytes(100, 2), { failReadAt: 50 });
    await expect(bad.read(40, 20)).rejects.toMatchObject({ name: 'NotReadableError' });
    await expect(bad.read(0, 10)).resolves.toHaveLength(10);
  });
});

describe('MemoryFileSink', () => {
  it('records offsets, flags non-contiguous writes, and fails the nth write', async () => {
    const s = new MemoryFileSink({ failAtWrite: 2 });
    await s.write(0, new Uint8Array(3));
    await s.write(5, new Uint8Array(1));
    await expect(s.write(6, new Uint8Array(1))).rejects.toMatchObject({ name: 'QuotaExceededError' });
    expect(s.violations).toEqual(['offset 5, expected 3']);
  });

  it('abortFailsAfterWrite: abort works before any write and rejects after one', async () => {
    await expect(new MemoryFileSink({ abortFailsAfterWrite: true }).abort()).resolves.toBeUndefined();
    const s = new MemoryFileSink({ abortFailsAfterWrite: true });
    await s.write(0, new Uint8Array(1));
    await expect(s.abort()).rejects.toMatchObject({ name: 'SinkError', code: 'write_failed' });
    expect(s.aborted).toBe(false);
  });
});

describe('installNonceSpy', () => {
  it('flags a repeated (key, nonce) even across separate imports of the same key bytes', async () => {
    const spy = installNonceSpy();
    try {
      const raw = new Uint8Array(32).fill(7);
      const iv = new Uint8Array(12);
      for (let i = 0; i < 2; i++) {
        const k = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
        await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new Uint8Array(1));
      }
      expect(spy.uses).toBe(2);
      expect(spy.violations).toHaveLength(1);
    } finally {
      spy.uninstall();
    }
  });

  it('does not report reuse for distinct keys created without raw import', async () => {
    const spy = installNonceSpy();
    try {
      const iv = new Uint8Array(12);
      for (let i = 0; i < 2; i++) {
        const k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
        await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new Uint8Array(1));
      }
      expect(spy.violations).toEqual([]);
    } finally {
      spy.uninstall();
    }
  });
});
