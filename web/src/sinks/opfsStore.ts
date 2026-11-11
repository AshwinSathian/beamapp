// Worker-side logic of the OPFS staging sink (sinks.md 1b). Pure over injected OPFS-shaped handles, so it runs
// in a unit test; workers/opfs.worker.ts binds it to navigator.storage.getDirectory().
//
// Wire (one request in flight at a time; replies echo the request type):
//   {t:'begin', name}            -> {t:'began'}        create the file and its sync handle
//   {t:'write', offset, data}    -> {t:'wrote'}        offset must equal the bytes written so far (else bad_offset)
//   {t:'finish', size}           -> {t:'finished'}     written == size (else size_mismatch), flush, close the handle
//   {t:'abort'}                  -> {t:'aborted'}      close the handle, remove the file; idempotent
//   {t:'sweep'}                  -> {t:'swept'}        remove every OPFS_NAME_PREFIX entry that no tab holds (see
//                                                      LockGuard): another tab's file is never touched
//   {t:'probe'}                  -> {t:'probed', ok}   create, write 1 byte, flush, close, remove a random file
//   any failure                  -> {t:'err', code}    a SinkError code; the file is removed first
// Names are validated: only OPFS_NAME_PREFIX + 22 base64url characters are ever created or removed, so a file name
// from the manifest can never reach OPFS (sinks.md 1b).
import { SinkError } from '../engine/errors';
import { b64uEncode, randomBytes } from '../engine/bytes';
import { mapFsError } from './fsa';

export const OPFS_NAME_PREFIX = 'beam-';
const NAME_RE = new RegExp(`^${OPFS_NAME_PREFIX}[A-Za-z0-9_-]{22}$`);

export function newOpfsName(): string {
  return OPFS_NAME_PREFIX + b64uEncode(randomBytes(16));
}

/**
 * Runs `fn` only if no tab holds `name`. Each tab holds a Web Lock named `beam-opfs:<name>` for as long as its file
 * exists (opfs.ts holdLock), so a sweep in tab B can never delete tab A's file; a crashed tab's lock is released by
 * the browser, so its file becomes sweepable. Without Web Locks nothing is swept.
 */
export type LockGuard = (name: string, fn: () => Promise<void>) => Promise<void>;
export const lockName = (name: string): string => `beam-opfs:${name}`;
export const webLockGuard: LockGuard = async (name, fn) => {
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  if (!locks) return;
  await locks.request(lockName(name), { ifAvailable: true }, async (lock) => {
    if (lock) await fn();
  });
};

export interface SyncHandleLike {
  write(data: Uint8Array, o: { at: number }): number;
  flush(): void;
  close(): void;
}
export interface OpfsFileHandleLike {
  createSyncAccessHandle(): Promise<SyncHandleLike>;
  getFile(): Promise<Blob>;
}
export interface OpfsDirLike {
  getFileHandle(name: string, o?: { create?: boolean }): Promise<OpfsFileHandleLike>;
  removeEntry(name: string): Promise<void>;
  keys(): AsyncIterable<string>;
}

export type StoreRequest =
  | { t: 'begin'; name: string }
  | { t: 'write'; offset: number; data: ArrayBuffer }
  | { t: 'finish'; size: number }
  | { t: 'abort' }
  | { t: 'sweep' }
  | { t: 'probe' };
export type StoreReply =
  | { t: 'began' | 'wrote' | 'finished' | 'aborted' | 'swept' }
  | { t: 'probed'; ok: boolean }
  | { t: 'err'; code: string };

interface Active {
  name: string;
  h: SyncHandleLike | null;
  written: number;
}

export class OpfsStore {
  private active: Active | null = null;

  constructor(
    private readonly root: () => Promise<OpfsDirLike>,
    private readonly guard: LockGuard = (_n, fn) => fn(),
  ) {}

  async handle(m: StoreRequest): Promise<StoreReply> {
    // A second begin must fail without touching the file the first one is still writing.
    const refusesBegin = m.t === 'begin' && this.active !== null;
    try {
      switch (m.t) {
        case 'begin':
          await this.begin(m.name);
          return { t: 'began' };
        case 'write':
          this.write(m.offset, new Uint8Array(m.data));
          return { t: 'wrote' };
        case 'finish':
          this.finish(m.size);
          return { t: 'finished' };
        case 'abort':
          await this.drop();
          return { t: 'aborted' };
        case 'sweep':
          await this.sweep();
          return { t: 'swept' };
        case 'probe':
          return { t: 'probed', ok: await this.probe() };
        default:
          throw new SinkError('write_failed');
      }
    } catch (e) {
      if (m.t !== 'sweep' && m.t !== 'probe' && !refusesBegin) await this.drop().catch(() => undefined);
      return { t: 'err', code: mapFsError(e).code };
    }
  }

  private async begin(name: string): Promise<void> {
    if (!NAME_RE.test(name)) throw new SinkError('bad_path');
    if (this.active) throw new SinkError('write_failed');
    const dir = await this.root();
    const a: Active = { name, h: null, written: 0 };
    this.active = a; // set first so a failure below removes the half-created file
    const fh = await dir.getFileHandle(name, { create: true });
    a.h = await fh.createSyncAccessHandle();
  }

  private write(offset: number, data: Uint8Array): void {
    const a = this.active;
    if (!a?.h) throw new SinkError('write_failed');
    if (offset !== a.written) throw new SinkError('bad_offset');
    if (data.byteLength === 0) return;
    const n = a.h.write(data, { at: offset });
    if (n !== data.byteLength) throw new SinkError('write_failed'); // a short write is never retried
    a.written += n;
  }

  private finish(size: number): void {
    const a = this.active;
    if (!a?.h) throw new SinkError('write_failed');
    if (a.written !== size) throw new SinkError('size_mismatch');
    a.h.flush();
    a.h.close();
    this.active = null; // the finished file now belongs to the page (staged); the page removes it
  }

  private async drop(): Promise<void> {
    const a = this.active;
    this.active = null;
    if (!a) return;
    try {
      a.h?.close();
    } catch {
      /* already closed or invalid: the removal below is what matters */
    }
    const dir = await this.root();
    await dir.removeEntry(a.name).catch(() => undefined); // NotFoundError: nothing to remove
  }

  private async sweep(): Promise<void> {
    const dir = await this.root();
    const doomed: string[] = [];
    for await (const k of dir.keys()) {
      if (k.startsWith(OPFS_NAME_PREFIX) && k !== this.active?.name) doomed.push(k);
    }
    for (const k of doomed) await this.guard(k, () => dir.removeEntry(k).catch(() => undefined));
  }

  private async probe(): Promise<boolean> {
    // Not OPFS_NAME_PREFIX: another tab's sweep must not delete this file mid-probe (it would read as 'no OPFS').
    const name = 'beamprobe-' + newOpfsName().slice(OPFS_NAME_PREFIX.length);
    let dir: OpfsDirLike | undefined;
    try {
      dir = await this.root();
      const h = await (await dir.getFileHandle(name, { create: true })).createSyncAccessHandle();
      try {
        if (h.write(new Uint8Array([1]), { at: 0 }) !== 1) return false;
        h.flush();
      } finally {
        h.close();
      }
      return true;
    } catch {
      return false; // a private window throws UnknownError here (sinks.md 1b)
    } finally {
      await dir?.removeEntry(name).catch(() => undefined);
    }
  }
}

export interface ServePort {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

/** Binds a store to a port: requests in, replies out, strictly in arrival order. */
export function serveStore(port: ServePort, store: OpfsStore): void {
  let chain: Promise<void> = Promise.resolve();
  port.onmessage = (ev) => {
    const m = ev.data as StoreRequest | null;
    if (typeof m !== 'object' || m === null || typeof m.t !== 'string') return;
    chain = chain.then(async () => {
      port.postMessage(await store.handle(m));
    });
  };
}
