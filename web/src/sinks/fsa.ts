// File System Access sinks (sinks.md 2). Handles are typed structurally so tests can use in-memory fakes.
//
// Rules:
//   - Pickers (pickSaveFile, pickDirectory) are called synchronously from the Save click; they only wrap
//     window.showSaveFilePicker / showDirectoryPicker({ mode: 'readwrite', id: 'beamapp-receive' }).
//   - createWritable() is called with NO options or { keepExistingData: false }; never keepExistingData: true.
//   - write(offset, data) -> writable.write({ type: 'write', position: offset, data }). Offsets must be contiguous
//     from 0 (engine.md 2); a non-contiguous offset rejects with SinkError('bad_offset') without writing.
//   - close() -> writable.close(). abort() -> writable.abort(), then parent.removeEntry(name) ONLY when this sink
//     created the entry (FsaDirTarget passes parent; a picker handle passes null, and aborting it leaves the
//     user's chosen file as it was, because createWritable writes into a swap file until close). abort never throws.
//   - FsaDirTarget.ensureDir(segments) creates each directory with getDirectoryHandle(name, {create: true}).
//   - FsaDirTarget.openFile(segments) NEVER opens an existing file (the receiver's folder may already hold one):
//       1. probe getFileHandle(name) WITHOUT create. NotFoundError -> the name is free.
//       2. the name exists -> try the next suffix "<stem> (n)<.ext>" for n = 1, 2, ... (ext = text from the last
//          '.', unless that '.' is the first character, then there is no ext), probing each, until one is free;
//          more than 999 attempts -> SinkError('bad_path').
//       3. create the free name with getFileHandle(name, {create: true}).
//     A TypeError at any probe or create (a name Chrome refuses) restarts the procedure ONCE with '_' + name;
//     a second TypeError -> SinkError('bad_path').
//     Existing files are never written, truncated or removed, on success or on abort.
//   - mapFsError: DOMException/Error name 'QuotaExceededError' -> SinkError('disk_full'); 'NotAllowedError' or
//     'SecurityError' -> SinkError('permission'); a SinkError passes through; anything else -> SinkError('write_failed').
//     Every rejection from a handle or writable goes through mapFsError.
import type { FileSink } from '../engine/io';
import { SinkError } from '../engine/errors';
import { P } from '../engine/params';

/** Slice size for read-back verification reads (sinks.md 6, frontend.md 8). */
export const READBACK_SLICE_BYTES = 4 * 1024 * 1024;

export interface FsaWritableLike {
  write(p: { type: 'write'; position: number; data: Uint8Array }): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}
export interface FsaFileHandleLike {
  readonly kind: 'file';
  readonly name: string;
  createWritable(opts?: { keepExistingData?: boolean }): Promise<FsaWritableLike>;
  getFile(): Promise<Blob>;
}
export interface FsaDirectoryHandleLike {
  readonly kind: 'directory';
  readonly name: string;
  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<FsaDirectoryHandleLike>;
  getFileHandle(name: string, o?: { create?: boolean }): Promise<FsaFileHandleLike>;
  removeEntry(name: string): Promise<void>;
}

// The File System Access pickers are not in lib.dom for every TS target; type them locally.
interface FsaWindow {
  showSaveFilePicker(o: { suggestedName: string }): Promise<FsaFileHandleLike>;
  showDirectoryPicker(o: { mode: 'readwrite'; id: string }): Promise<FsaDirectoryHandleLike>;
}

// No await before the picker call: it must run inside the click's transient activation (sinks.md 2).
export function pickSaveFile(suggestedName: string): Promise<FsaFileHandleLike> {
  return (window as unknown as FsaWindow).showSaveFilePicker({ suggestedName });
}
export function pickDirectory(): Promise<FsaDirectoryHandleLike> {
  return (window as unknown as FsaWindow).showDirectoryPicker({ mode: 'readwrite', id: 'beamapp-receive' });
}

export function mapFsError(e: unknown): SinkError {
  if (e instanceof SinkError) return e;
  const name = typeof e === 'object' && e !== null ? (e as { name?: unknown }).name : undefined;
  if (name === 'QuotaExceededError') return new SinkError('disk_full');
  if (name === 'NotAllowedError' || name === 'SecurityError') return new SinkError('permission');
  return new SinkError('write_failed');
}

const isName = (e: unknown, n: string) =>
  typeof e === 'object' && e !== null && (e as { name?: unknown }).name === n;

export class FsaFileSink implements FileSink {
  private next = 0;
  private state: 'open' | 'closed' | 'dead' = 'open';

  private constructor(
    private readonly w: FsaWritableLike,
    private readonly handle: FsaFileHandleLike,
    private readonly parent: FsaDirectoryHandleLike | null,
  ) {}

  /** The file this sink writes (read-back verification re-reads it after close, sinks.md 6). */
  get file(): FsaFileHandleLike {
    return this.handle;
  }

  /** `parent` is needed for abort's removeEntry; null for a handle from showSaveFilePicker (abort then only aborts). */
  static async open(handle: FsaFileHandleLike, parent: FsaDirectoryHandleLike | null): Promise<FsaFileSink> {
    try {
      return new FsaFileSink(await handle.createWritable(), handle, parent);
    } catch (e) {
      throw mapFsError(e);
    }
  }

  async write(offset: number, data: Uint8Array): Promise<void> {
    if (this.state !== 'open') throw new SinkError('write_failed');
    if (offset !== this.next) throw new SinkError('bad_offset');
    this.next = offset + data.length; // before the await: an overlapping write fails bad_offset
    try {
      await this.w.write({ type: 'write', position: offset, data });
    } catch (e) {
      // A failed write leaves a hole; never report this file complete (lossless). Drop the partial entry now.
      await this.abort();
      throw mapFsError(e);
    }
  }

  async close(): Promise<void> {
    if (this.state !== 'open') throw new SinkError('write_failed');
    try {
      await this.w.close();
      this.state = 'closed';
    } catch (e) {
      await this.abort();
      throw mapFsError(e);
    }
  }

  /** Idempotent, never throws. Removes only an entry this sink created (parent non-null). */
  async abort(): Promise<void> {
    if (this.state !== 'open') return;
    this.state = 'dead';
    try {
      await this.w.abort();
    } catch {
      // already failed or closed; still remove the partial entry below
    }
    if (!this.parent) return;
    try {
      await this.parent.removeEntry(this.handle.name);
    } catch {
      // best effort
    }
  }
}

const utf8 = new TextEncoder();

/** stem + suffix within 255 UTF-8 bytes: the stem is cut at a code-point boundary (sinks.md 2). */
function fitName(stem: string, suffix: string): string {
  let room = P.manifest.maxNameBytes - utf8.encode(suffix).length;
  let out = '';
  for (const ch of stem) {
    room -= utf8.encode(ch).length;
    if (room < 0) break;
    out += ch;
  }
  return out + suffix;
}

/** Longest " (n)" probe run before giving up (sinks.md 2). */
const MAX_PROBES = 999;

export class FsaDirTarget {
  constructor(private readonly root: FsaDirectoryHandleLike) {}

  async ensureDir(segments: string[]): Promise<FsaDirectoryHandleLike> {
    let dir = this.root;
    try {
      for (const s of segments) dir = await dir.getDirectoryHandle(s, { create: true });
    } catch (e) {
      throw mapFsError(e);
    }
    return dir;
  }

  /** Creates parent directories as needed; picks a free name (header rule) so existing files are untouched. */
  async openFile(segments: string[]): Promise<FsaFileSink> {
    const dir = await this.ensureDir(segments.slice(0, -1));
    const name = segments[segments.length - 1];
    if (name === undefined) throw new SinkError('bad_path');
    let handle: FsaFileHandleLike;
    try {
      handle = await this.createFree(dir, name);
    } catch (e) {
      if (!(isName(e, 'TypeError') || e instanceof TypeError)) throw mapFsError(e);
      try {
        handle = await this.createFree(dir, '_' + name);
      } catch (e2) {
        throw e2 instanceof TypeError || isName(e2, 'TypeError') ? new SinkError('bad_path') : mapFsError(e2);
      }
    }
    try {
      return await FsaFileSink.open(handle, dir);
    } catch (e) {
      // createFree already made the empty entry and nobody holds a sink to abort it.
      await dir.removeEntry(handle.name).catch(() => {});
      throw e;
    }
  }

  /** Probe without create; create the first free "<stem> (n)<.ext>". Raw errors propagate to openFile. */
  private async createFree(dir: FsaDirectoryHandleLike, name: string): Promise<FsaFileHandleLike> {
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let n = 0; n <= MAX_PROBES; n++) {
      const candidate = fitName(stem, n === 0 ? ext : ` (${n})${ext}`);
      try {
        await dir.getFileHandle(candidate);
        continue; // a file has this name
      } catch (e) {
        // A directory of this name makes the probe fail with TypeMismatchError: also taken.
        if (isName(e, 'TypeMismatchError')) continue;
        if (!isName(e, 'NotFoundError')) throw e;
      }
      const h = await dir.getFileHandle(candidate, { create: true });
      // The API has no exclusive create; if someone made it between probe and create it is not empty.
      if ((await h.getFile()).size === 0) return h;
    }
    throw new SinkError('bad_path');
  }
}
