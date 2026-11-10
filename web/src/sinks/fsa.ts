// File System Access sinks (sinks.md 2). Handles are typed structurally so tests can use in-memory fakes.
//
// Rules:
//   - Pickers (pickSaveFile, pickDirectory) are called synchronously from the Save click; they only wrap
//     window.showSaveFilePicker / showDirectoryPicker({ mode: 'readwrite', id: 'beamapp-receive' }).
//   - createWritable() is called with NO options or { keepExistingData: false }; never keepExistingData: true.
//   - write(offset, data) -> writable.write({ type: 'write', position: offset, data }). Offsets must be contiguous
//     from 0 (engine.md 2); a non-contiguous offset rejects with SinkError('bad_offset') without writing.
//   - close() -> writable.close(). abort() -> writable.abort(), then parent.removeEntry(name). abort never throws.
//   - FsaDirTarget.ensureDir(segments) creates each directory with getDirectoryHandle(name, {create: true}).
//   - FsaDirTarget.openFile(segments): getFileHandle(name, {create: true}); a TypeError (a name Chrome refuses)
//     retries ONCE with '_' + name; a second TypeError -> SinkError('bad_path').
//   - mapFsError: DOMException/Error name 'QuotaExceededError' -> SinkError('disk_full'); 'NotAllowedError' or
//     'SecurityError' -> SinkError('permission'); a SinkError passes through; anything else -> SinkError('write_failed').
//     Every rejection from a handle or writable goes through mapFsError.
import type { FileSink } from '../engine/io';
import type { SinkError } from '../engine/errors';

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

export function pickSaveFile(suggestedName: string): Promise<FsaFileHandleLike> {
  throw new Error('not implemented: SINK-FSA');
}
export function pickDirectory(): Promise<FsaDirectoryHandleLike> {
  throw new Error('not implemented: SINK-FSA');
}

export function mapFsError(e: unknown): SinkError {
  throw new Error('not implemented: SINK-FSA');
}

export class FsaFileSink implements FileSink {
  /** `parent` is needed for abort's removeEntry; null for a handle from showSaveFilePicker (abort then only aborts). */
  static open(handle: FsaFileHandleLike, parent: FsaDirectoryHandleLike | null): Promise<FsaFileSink> {
    throw new Error('not implemented: SINK-FSA');
  }
  write(offset: number, data: Uint8Array): Promise<void> {
    throw new Error('not implemented: SINK-FSA');
  }
  close(): Promise<void> {
    throw new Error('not implemented: SINK-FSA');
  }
  abort(): Promise<void> {
    throw new Error('not implemented: SINK-FSA');
  }
}

export class FsaDirTarget {
  constructor(root: FsaDirectoryHandleLike) {
    throw new Error('not implemented: SINK-FSA');
  }
  ensureDir(segments: string[]): Promise<FsaDirectoryHandleLike> {
    throw new Error('not implemented: SINK-FSA');
  }
  /** Creates parent directories as needed. */
  openFile(segments: string[]): Promise<FsaFileSink> {
    throw new Error('not implemented: SINK-FSA');
  }
}
