// SCR-OPFS: ReceiverSession handling of a staged OPFS file (sinks.md 1b): the Save file click is synchronous, the
// button stays usable, Discard frees at once, Close removes after OPFS_CLEANUP_DELAY_MS, pagehide removes.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPFS_CLEANUP_DELAY_MS, OpfsFileSink } from '../sinks/opfs';
import { opfsRig, bytes } from '../sinks/testing/opfsHarness';

const revoked = { n: 0 };
let captured: { onStaged?: (s: unknown, name: string) => void } = {};
vi.mock('./receiver.deps', () => ({
  ReceiverDeps: class {
    constructor(env: typeof captured) {
      captured = env;
    }
    run() {
      return undefined;
    }
  },
}));

const listeners: Record<string, ((e: { persisted: boolean }) => void)[]> = {};
beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.$state = (x: unknown) => x;
  g.window = { close: () => undefined };
  g.document = { visibilityState: 'hidden' };
  g.addEventListener = (n: string, f: (e: { persisted: boolean }) => void) => (listeners[n] ??= []).push(f);
  g.removeEventListener = (n: string, f: (e: { persisted: boolean }) => void) => {
    listeners[n] = (listeners[n] ?? []).filter((x) => x !== f);
  };
});
beforeEach(() => {
  vi.useFakeTimers();
  revoked.n = 0;
  for (const k of Object.keys(listeners)) listeners[k] = [];
});
afterEach(() => {
  vi.useRealTimers();
});

async function staged(saved: { file: Blob; name: string }[] = []) {
  const { ReceiverSession } = await import('./receiver.session.svelte');
  const s = new ReceiverSession({
    slotId: 'S'.repeat(22),
    kLink: new Uint8Array(32),
    inAppName: null,
    inAppBrowser: false,
    webrtc: true,
    verifyAvailable: false,
    origin: 'http://x.test',
    saveFile: (file: Blob, name: string) => {
      saved.push({ file, name });
      return () => {
        revoked.n++;
      };
    },
  } as never);
  const r = opfsRig();
  const sink = await OpfsFileSink.open({ port: r.port, root: r.dir, size: 3, lock: r.lock });
  await sink.write(0, bytes(3));
  await sink.close();
  captured.onStaged?.(sink.staged, 'my file.bin');
  await vi.advanceTimersByTimeAsync(0);
  return { s, r, saved };
}

describe('ReceiverSession staged file', () => {
  it('holds the file, Save file is synchronous and repeatable', async () => {
    const { s, saved } = await staged();
    expect(s.holdsStaged).toBe(true);
    expect(s.staged?.file).not.toBeNull(); // resolved before any click
    s.saveStaged();
    s.saveStaged();
    expect(saved.map((x) => x.name)).toEqual(['my file.bin', 'my file.bin']);
    expect(s.staged?.saves).toBe(2);
  });

  it('Save file does nothing before the file is resolved', async () => {
    const { ReceiverSession } = await import('./receiver.session.svelte');
    const saved: unknown[] = [];
    const s = new ReceiverSession({
      slotId: 'S'.repeat(22),
      kLink: null,
      saveFile: (f: unknown) => saved.push(f),
    } as never);
    s.saveStaged();
    expect(saved).toEqual([]);
  });

  it('Discard revokes every object URL and removes the pagehide listener', async () => {
    const { s } = await staged();
    s.saveStaged();
    s.saveStaged();
    expect(revoked.n).toBe(0);
    await s.discardStaged();
    expect(revoked.n).toBe(2);
    expect(listeners.pagehide ?? []).toEqual([]);
  });

  it('Close revokes the URLs only after the cleanup delay', async () => {
    const { s } = await staged();
    s.saveStaged();
    s.close();
    expect(revoked.n).toBe(0);
    await vi.advanceTimersByTimeAsync(OPFS_CLEANUP_DELAY_MS);
    expect(revoked.n).toBe(1);
  });

  it('Save never removes the file', async () => {
    const { s, r } = await staged();
    s.saveStaged();
    expect(r.dir.files.size).toBe(1);
  });

  it('Discard removes it at once and releases the lock', async () => {
    const { s, r } = await staged();
    await s.discardStaged();
    expect(s.holdsStaged).toBe(false);
    expect(r.dir.files.size).toBe(0);
    expect(r.held.size).toBe(0);
  });

  it('Close removes it only after the cleanup delay', async () => {
    const { s, r } = await staged();
    s.close();
    await vi.advanceTimersByTimeAsync(OPFS_CLEANUP_DELAY_MS - 1);
    expect(r.dir.files.size).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(r.dir.files.size).toBe(0);
    expect(s.holdsStaged).toBe(false);
  });

  it('pagehide removes it, but not when the page may be restored from the back-forward cache', async () => {
    const { r } = await staged();
    listeners.pagehide?.forEach((f) => f({ persisted: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(r.dir.files.size).toBe(1);
    listeners.pagehide?.forEach((f) => f({ persisted: false }));
    await vi.advanceTimersByTimeAsync(0);
    expect(r.dir.files.size).toBe(0);
  });
});
