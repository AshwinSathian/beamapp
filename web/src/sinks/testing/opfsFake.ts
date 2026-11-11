// In-memory OPFS directory for sink tests: sync access handles, getFile, removeEntry, keys. Failures are injected
// by field, not by mocking, so tests read like the browser behaviour they model.
import type { OpfsDirLike, OpfsFileHandleLike, SyncHandleLike } from '../opfsStore';

const named = (name: string, message = name) => Object.assign(new Error(message), { name });

export class FakeOpfsFile implements OpfsFileHandleLike {
  bytes = new Uint8Array(0);
  handleOpen = false;
  constructor(private readonly dir: FakeOpfsDir) {}
  createSyncAccessHandle(): Promise<SyncHandleLike> {
    const d = this.dir;
    if (d.failCreateHandle) return Promise.reject(named(d.failCreateHandle));
    this.handleOpen = true;
    return Promise.resolve({
      write: (data, o) => {
        if (d.quota !== undefined && this.bytes.length + data.length > d.quota)
          throw named('QuotaExceededError');
        if (d.failWriteAfter !== undefined && d.writeCalls++ >= d.failWriteAfter)
          throw named(d.failWriteWith);
        const end = o.at + data.length;
        if (end > this.bytes.length) {
          const grown = new Uint8Array(end);
          grown.set(this.bytes);
          this.bytes = grown;
        }
        this.bytes.set(data, o.at);
        return d.shortWrite ? data.length - 1 : data.length;
      },
      flush: () => undefined,
      close: () => {
        this.handleOpen = false;
      },
    });
  }
  getFile(): Promise<Blob> {
    return Promise.resolve(new Blob([this.bytes.slice()]));
  }
}

export class FakeOpfsDir implements OpfsDirLike {
  readonly files = new Map<string, FakeOpfsFile>();
  quota: number | undefined;
  failCreateHandle: string | null = null;
  failWriteAfter: number | undefined;
  failWriteWith = 'UnknownError';
  writeCalls = 0;
  shortWrite = false;
  /** Names in this set make getFileHandle(..., {create:true}) throw QuotaExceededError once, then clear. */
  failCreateOnce: string | null = null;

  getFileHandle(name: string, o?: { create?: boolean }): Promise<OpfsFileHandleLike> {
    if (o?.create && this.failCreateOnce) {
      const n = this.failCreateOnce;
      this.failCreateOnce = null;
      return Promise.reject(named(n));
    }
    let f = this.files.get(name);
    if (!f) {
      if (!o?.create) return Promise.reject(named('NotFoundError'));
      f = new FakeOpfsFile(this);
      this.files.set(name, f);
    }
    return Promise.resolve(f);
  }
  removeEntry(name: string): Promise<void> {
    if (!this.files.delete(name)) return Promise.reject(named('NotFoundError'));
    return Promise.resolve();
  }
  async *keys(): AsyncIterable<string> {
    await Promise.resolve();
    for (const k of [...this.files.keys()]) yield k;
  }
}
