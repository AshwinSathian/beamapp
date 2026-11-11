// Page side of the OPFS staging sink (sinks.md 1b). The bytes go to a dedicated worker that owns the sync access
// handle (opfsStore.ts); the page keeps only the request/reply loop, so back-pressure reaches the engine and no
// second copy of the data stays in the page.
//
//   OpfsFileSink.open({port, root, size, clock?}): sweeps leftovers (except `keep`), creates the staging file, and on
//     disk_full sweeps once more and retries once. The OPFS name is random; the real file name never enters OPFS.
//   write(offset, data): contiguous from 0 (SinkError('bad_offset')). Zero copy only when `data` spans its whole
//     buffer (as swstream.ts); the buffer is transferred. Resolves when the worker has written it.
//   close(): size check (size_mismatch), flush, then `staged` holds the disk-backed file. Not yet saved.
//   abort(): before close: removes the file, idempotent. After close: no-op (the staged file is the user's).
//   OpfsStaged.file(): the finished File. discard(): removes the file, idempotent.
import { SinkError } from '../engine/errors';
import type { FileSink } from '../engine/io';
import { lockName, newOpfsName, type OpfsDirLike, type StoreReply, type StoreRequest } from './opfsStore';
import type { PortLike } from './swstream';

export { OPFS_NAME_PREFIX } from './opfsStore';

/** A staged file is removed this long after Close, so a browser copy that is still reading can finish (frontend.md 8). */
export const OPFS_CLEANUP_DELAY_MS = 600_000;

/** The capability probe gives up after this long (a worker that never answers means no OPFS). */
export const OPFS_PROBE_TIMEOUT_MS = 3000;

/** One request at a time over a port; a reply of type `err` becomes a SinkError. */
export class OpfsCaller {
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private readonly port: PortLike) {}

  call(req: StoreRequest, transfer: Transferable[] = []): Promise<StoreReply> {
    const run = (): Promise<StoreReply> =>
      new Promise((resolve, reject) => {
        this.port.onmessage = (ev) => {
          const r = ev.data as StoreReply | null;
          if (typeof r !== 'object' || r === null) return;
          this.port.onmessage = null;
          if (r.t === 'err') reject(new SinkError(r.code));
          else resolve(r);
        };
        this.port.postMessage(req, transfer);
      });
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    return next;
  }
}

/** Resolves true only when the worker's create/write/flush/close/remove round trip works within timeoutMs. */
export async function probeOpfs(
  port: PortLike,
  o: { timeoutMs: number; setTimeout?: typeof setTimeout; clearTimeout?: typeof clearTimeout },
): Promise<boolean> {
  const st = o.setTimeout ?? setTimeout;
  const ct = o.clearTimeout ?? clearTimeout;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((res) => {
    timer = st(() => {
      res(false);
    }, o.timeoutMs);
  });
  try {
    const probe = new OpfsCaller(port)
      .call({ t: 'probe' })
      .then((r) => r.t === 'probed' && r.ok)
      .catch(() => false);
    return await Promise.race([probe, timeout]);
  } finally {
    ct(timer);
  }
}

const once = (f: (() => void) | undefined): (() => void) => {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    f?.();
  };
};

/** Holds the Web Lock for one OPFS name until released; resolves once it is held. No Web Locks: a no-op. */
export async function holdLock(name: string): Promise<() => void> {
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  if (!locks) return () => undefined;
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ok = await new Promise<boolean>((acquired) => {
    locks
      .request(lockName(name), () => {
        acquired(true);
        return held;
      })
      .catch(() => {
        acquired(false); // SecurityError in a sandboxed context: no lock, same as no Web Locks
      });
  });
  return ok ? release : () => undefined;
}

export class OpfsStaged {
  private gone = false;
  constructor(
    readonly name: string,
    readonly size: number,
    private readonly root: OpfsDirLike,
    private readonly release: () => void = () => undefined,
  ) {}
  async file(): Promise<File | Blob> {
    if (this.gone) throw new SinkError('write_failed');
    return (await this.root.getFileHandle(this.name)).getFile();
  }
  async discard(): Promise<void> {
    if (this.gone) return;
    this.gone = true;
    await this.root.removeEntry(this.name).catch(() => undefined);
    this.release(); // after the removal: until then no sweep may touch the file
  }
}

type State = 'open' | 'staged' | 'dead';

export class OpfsFileSink implements FileSink {
  private next = 0;
  private closing = false;
  private state: State = 'open';
  staged: OpfsStaged | null = null;

  private constructor(
    private readonly call: OpfsCaller,
    private readonly name: string,
    private readonly size: number,
    private readonly root: OpfsDirLike,
    private readonly release: () => void,
    private readonly dispose: () => void,
  ) {}

  /** `lock` defaults to a Web Lock; tests inject their own. The lock is taken BEFORE the file exists. */
  static async open(o: {
    port: PortLike;
    root: OpfsDirLike;
    size: number;
    lock?: (name: string) => Promise<() => void>;
    /** Called once when the worker is no longer needed (finished, aborted, failed): terminate it. */
    dispose?: () => void;
  }): Promise<OpfsFileSink> {
    const call = new OpfsCaller(o.port);
    const name = newOpfsName();
    const release = await (o.lock ?? holdLock)(name);
    const dispose = once(o.dispose);
    try {
      await call.call({ t: 'sweep' }).catch(() => undefined); // best effort, never blocks a receive
      try {
        await call.call({ t: 'begin', name });
      } catch (e) {
        if (!(e instanceof SinkError) || e.code !== 'disk_full') throw e;
        // sinks.md 1b: a quota error on create sweeps once and retries once
        await call.call({ t: 'sweep' }).catch(() => undefined);
        await call.call({ t: 'begin', name });
      }
    } catch (e) {
      dispose(); // let go of the worker's sync handle first
      await o.root.removeEntry(name).catch(() => undefined); // a dead worker cannot have removed it
      release();
      throw e;
    }
    return new OpfsFileSink(call, name, o.size, o.root, release, dispose);
  }

  async write(offset: number, data: Uint8Array): Promise<void> {
    if (this.state !== 'open') throw new SinkError('write_failed');
    if (offset !== this.next) {
      await this.abort(); // the worker never saw this write, so remove the partial file here
      throw new SinkError('bad_offset');
    }
    this.next += data.byteLength;
    if (data.byteLength === 0) return;
    const whole =
      data.byteOffset === 0 &&
      data.byteLength === data.buffer.byteLength &&
      data.buffer instanceof ArrayBuffer;
    const buf = whole ? data.buffer : data.slice().buffer;
    try {
      await this.call.call({ t: 'write', offset, data: buf }, [buf]);
    } catch (e) {
      this.state = 'dead';
      await this.wipe(); // a live worker already removed the file; a dead one could not
      throw e;
    }
  }

  async close(): Promise<void> {
    if (this.state !== 'open') throw new SinkError('write_failed');
    this.closing = true;
    try {
      await this.call.call({ t: 'finish', size: this.size });
    } catch (e) {
      this.state = 'dead';
      await this.wipe();
      throw e;
    }
    if (this.isDead()) {
      // abort() arrived while finish was in flight: nobody owns the finished file, so remove it here.
      await this.root.removeEntry(this.name).catch(() => undefined);
      this.release();
      this.dispose();
      throw new SinkError('write_failed');
    }
    this.dispose(); // the finished file is read and removed through the page's own directory handle
    this.state = 'staged';
    this.staged = new OpfsStaged(this.name, this.size, this.root, this.release);
  }

  /** Terminate the worker, remove the file through the page's own handle, then free the lock (in that order). */
  private async wipe(): Promise<void> {
    this.dispose();
    await this.root.removeEntry(this.name).catch(() => undefined);
    this.release();
  }

  /** Read through a method: TS would keep the 'open' narrowing across the await in close(). */
  private isDead(): boolean {
    return this.state !== 'open';
  }

  async abort(): Promise<void> {
    if (this.state !== 'open') return;
    this.state = 'dead';
    // A finish is in flight: close() sees the dead state, removes the file and disposes. Posting an abort now could
    // queue behind finish on a worker that is terminated before it answers, and never settle.
    if (this.closing) return;
    await this.call.call({ t: 'abort' }).catch(() => undefined);
    this.release();
    this.dispose();
  }
}

/**
 * Hands the staged File to the browser: object URL + anchor with `download`, clicked inside the user's Save click.
 * Returns the revoke function: the caller calls it with the file's cleanup (Discard, Close delay, pagehide), never
 * earlier, because a multi-GB copy may still be reading the URL.
 */
export function saveStagedFile(file: Blob, filename: string): () => void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  return () => {
    URL.revokeObjectURL(url);
  };
}
