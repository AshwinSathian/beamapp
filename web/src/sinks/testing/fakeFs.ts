// In-memory File System Access handles for sink tests. Infrastructure: complete.
import type { FsaDirectoryHandleLike, FsaFileHandleLike, FsaWritableLike } from '../fsa';

export class FakeWritable implements FsaWritableLike {
  readonly writes: { position: number; length: number }[] = [];
  state: 'open' | 'closed' | 'aborted' = 'open';
  /** Error thrown by the next write, then cleared. */
  failNextWrite: Error | null = null;
  private chunks = new Map<number, Uint8Array>();

  constructor(private readonly file: FakeFileHandle) {}

  write(p: { type: 'write'; position: number; data: Uint8Array }): Promise<void> {
    if (this.state !== 'open') return Promise.reject(new TypeError('writable not open'));
    if (this.failNextWrite) {
      const e = this.failNextWrite;
      this.failNextWrite = null;
      return Promise.reject(e);
    }
    this.writes.push({ position: p.position, length: p.data.length });
    this.chunks.set(p.position, p.data.slice());
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.state = 'closed';
    const size = Math.max(0, ...[...this.chunks].map(([pos, d]) => pos + d.length));
    const out = new Uint8Array(size);
    for (const [pos, d] of this.chunks) out.set(d, pos);
    this.file.content = out;
    return Promise.resolve();
  }
  abort(): Promise<void> {
    this.state = 'aborted';
    return Promise.resolve();
  }
}

export class FakeFileHandle implements FsaFileHandleLike {
  readonly kind = 'file' as const;
  content = new Uint8Array(0);
  readonly createWritableCalls: ({ keepExistingData?: boolean } | undefined)[] = [];
  readonly writables: FakeWritable[] = [];
  constructor(readonly name: string) {}
  createWritable(opts?: { keepExistingData?: boolean }): Promise<FakeWritable> {
    this.createWritableCalls.push(opts);
    const w = new FakeWritable(this);
    this.writables.push(w);
    return Promise.resolve(w);
  }
  getFile(): Promise<Blob> {
    return Promise.resolve(new Blob([this.content.slice()]));
  }
}

export class FakeDirHandle implements FsaDirectoryHandleLike {
  readonly kind = 'directory' as const;
  readonly dirs = new Map<string, FakeDirHandle>();
  readonly files = new Map<string, FakeFileHandle>();
  readonly removed: string[] = [];
  /** Names for which getFileHandle throws TypeError (as Chrome does for '.lnk', 'desktop.ini'). */
  refuse = new Set<string>();
  /** Error thrown by every getFileHandle when set. */
  failGetFile: Error | null = null;
  constructor(readonly name: string) {}

  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<FakeDirHandle> {
    let d = this.dirs.get(name);
    if (!d) {
      if (!o?.create) return Promise.reject(new DOMException('missing', 'NotFoundError'));
      d = new FakeDirHandle(name);
      this.dirs.set(name, d);
    }
    return Promise.resolve(d);
  }
  getFileHandle(name: string, o?: { create?: boolean }): Promise<FakeFileHandle> {
    if (this.failGetFile) return Promise.reject(this.failGetFile);
    if (this.refuse.has(name)) return Promise.reject(new TypeError(`Name is not allowed: ${name}`));
    let f = this.files.get(name);
    if (!f) {
      if (!o?.create) return Promise.reject(new DOMException('missing', 'NotFoundError'));
      f = new FakeFileHandle(name);
      this.files.set(name, f);
    }
    return Promise.resolve(f);
  }
  removeEntry(name: string): Promise<void> {
    this.removed.push(name);
    this.files.delete(name);
    this.dirs.delete(name);
    return Promise.resolve();
  }
}
