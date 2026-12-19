// File rows for the sender screens, derived from byte counts (screens.md 2, 5). Pure.
import type { FileRowData } from '../ui/fileList';
import type { FileFailReason } from '../engine/messages';
import type { PickedItem, SenderPhase } from './sender';

// copy.md files.* (row reasons)
export const FAIL_TEXT: Record<FileFailReason, string> = {
  changed: 'Changed while sending',
  unreadable: 'Couldn’t be read',
  too_large_for_sink: 'Too large for their browser',
  write_failed: 'Couldn’t be saved on their side',
};

/** copy.md files.unsendable: a readable file left out because its name cannot reach the receiver as is. */
export const UNSENDABLE_TEXT = 'Name can’t be sent as is. Rename it and add it again.';

export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
export const dirName = (path: string): string | undefined => {
  const i = path.lastIndexOf('/');
  return i > 0 ? path.slice(0, i) : undefined;
};

export function senderRows(
  files: readonly PickedItem[],
  phase: SenderPhase,
  progress: { sentBytes: number; ackedBytes: number },
  failed: readonly { fileIdx: number; reason: FileFailReason }[],
): FileRowData[] {
  const reasons = new Map(failed.map((f) => [f.fileIdx, f.reason]));
  const queued = phase === 'connecting' || phase === 'offering' || phase === 'sending';
  const finished = phase === 'done' || phase === 'partial';
  let base = 0;
  let activeSeen = false;
  return files.map((f, i) => {
    const start = base;
    base += f.size;
    const row: FileRowData = { id: i, name: baseName(f.path), size: f.size, status: 'idle' };
    const dir = dirName(f.path);
    if (dir) row.path = dir;
    const reason = reasons.get(i);
    if (reason) return { ...row, status: 'failed', reason: FAIL_TEXT[reason] };
    if (finished) return { ...row, status: 'done' };
    if (!queued) return row;
    if (phase !== 'sending') return { ...row, status: 'queued' };
    if (base <= progress.ackedBytes && !activeSeen) return { ...row, status: 'done' };
    if (!activeSeen && start <= progress.sentBytes && progress.sentBytes < base) {
      activeSeen = true;
      return { ...row, status: 'active', progress: (progress.sentBytes - start) / Math.max(1, f.size) };
    }
    return { ...row, status: base <= progress.ackedBytes ? 'done' : 'queued' };
  });
}
