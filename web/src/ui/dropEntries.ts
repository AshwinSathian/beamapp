// Reading dropped items (components.md DropZone). DataTransferItems die at the first `await`, so
// `collectDropped` runs synchronously in the drop handler; `readDropped` walks the saved entries afterwards.
// File names and paths are user data: nothing here logs them.

export interface Picked {
  file: File;
  /** Path relative to the dropped root, `/` separated, ending in the file name (`Photos/Alfama/a.jpg`). */
  path: string;
}
export interface Dropped {
  entries: FileSystemEntry[];
  /** Items the browser gave no entry for (plain files, or no webkitGetAsEntry). */
  files: File[];
  /** getAsFile() of a top-level file entry, used when the entry itself cannot be read (WebKit, synthetic drops). */
  direct?: Map<FileSystemEntry, File>;
}
export interface ReadResult {
  files: Picked[];
  /** Directories with nothing in them (the manifest keeps them). */
  emptyDirs: string[];
  /** Paths of files or folders the browser would not hand over; the flow shows them as failed rows (copy files.unreadable). */
  unreadable: string[];
  /** True when the walk stopped at the limit; `files` then holds what was read so far. */
  truncated: boolean;
}

export function collectDropped(dt: DataTransfer): Dropped {
  const out: Dropped = { entries: [], files: [], direct: new Map() };
  const items = Array.from(dt.items);
  for (const item of items) {
    if (item.kind !== 'file') continue;
    const entry = item.webkitGetAsEntry(); // Chromium, Firefox and Safari all have it
    if (entry) {
      out.entries.push(entry);
      const f = entry.isFile ? item.getAsFile() : null; // now: the item dies at the first await
      if (f) out.direct?.set(entry, f);
    } else {
      const f = item.getAsFile();
      if (f) out.files.push(f);
    }
  }
  if (!items.length) out.files.push(...Array.from(dt.files));
  return out;
}

const fileOf = (e: FileSystemFileEntry) =>
  new Promise<File>((res, rej) => {
    e.file(res, rej);
  });

/** readEntries returns at most ~100 at a time (Chromium); call until it returns none. */
async function children(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader();
  const all: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((res, rej) => {
      reader.readEntries(res, rej);
    });
    if (!batch.length) return all;
    all.push(...batch);
  }
}

export async function readDropped(
  d: Dropped,
  o: { limit: number; onCount?: (n: number) => void; signal?: AbortSignal },
): Promise<ReadResult> {
  const r: ReadResult = { files: [], emptyDirs: [], unreadable: [], truncated: false };
  let seen = 0;
  const bump = () => {
    seen++;
    o.onCount?.(seen);
    if (seen > o.limit) r.truncated = true;
    return !r.truncated;
  };
  async function walk(e: FileSystemEntry, prefix: string): Promise<void> {
    if (r.truncated || o.signal?.aborted) return;
    if (!bump()) return;
    const path = prefix + e.name;
    if (e.isFile) {
      try {
        r.files.push({ file: await fileOf(e as FileSystemFileEntry), path });
      } catch {
        const f = prefix ? undefined : d.direct?.get(e);
        if (f) r.files.push({ file: f, path });
        else r.unreadable.push(path); // never drop it silently (lossless)
      }
      return;
    }
    let kids: FileSystemEntry[];
    try {
      kids = await children(e as FileSystemDirectoryEntry);
    } catch {
      r.unreadable.push(path); // e.g. a folder without permission
      return;
    }
    if (!kids.length) r.emptyDirs.push(path);
    for (const k of kids) await walk(k, path + '/');
  }
  for (const f of d.files) {
    if (!bump()) break;
    r.files.push({ file: f, path: f.name });
  }
  for (const e of d.entries) await walk(e, '');
  return r;
}

/** `<input webkitdirectory>` and plain pickers: webkitRelativePath is `Folder/sub/a.txt` or empty. */
export const pickedFromInput = (files: FileList | File[]): Picked[] =>
  Array.from(files).map((file) => ({ file, path: file.webkitRelativePath || file.name }));

/** What FilePicker exposes through bind:this. */
export interface FilePickerApi {
  openFiles(): void;
  openFolder(): void;
}
