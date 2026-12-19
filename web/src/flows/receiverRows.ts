// File rows for the receiver screens, derived from the manifest and the flow state (screens.md 3, 5). Pure.
import type { FileFailReason } from '../engine/messages';
import type { FileRowData } from '../ui/fileList';
import type { ReceiveEntry } from './receiver.deps';
import type { ReceiverState } from './receiver';

// copy.md files.* (row reasons), receiver wording. path_too_long arrives as too_large_for_sink (Q25).
export const RECEIVER_FAIL_TEXT: Record<FileFailReason, string> = {
  changed: 'Changed on their device while sending',
  unreadable: 'Couldn’t be read on their device',
  too_large_for_sink: 'Couldn’t be saved here',
  write_failed: 'Couldn’t be saved here',
};
const VERIFIED = 'Verified'; // sinks.md 6: the only place the word appears
const MISMATCH = 'Didn’t match. Send it again.';

export function receiverRows(
  entries: readonly ReceiveEntry[],
  s: Pick<ReceiverState, 'phase' | 'progress' | 'doneFiles' | 'failedFiles' | 'verified' | 'verify'>,
): FileRowData[] {
  const failed = new Map(s.failedFiles.map((f) => [f.fileIdx, f.reason]));
  const doneSet = new Set(s.doneFiles); // one row per file: a scan per row is quadratic (audit N7)
  const receiving = s.phase === 'receiving';
  const finished = s.phase === 'done';
  let base = 0;
  let activeSeen = false;
  const rows: FileRowData[] = [];
  for (const e of entries) {
    if (e.kind !== 'file') continue;
    const start = base;
    base += e.size;
    const row: FileRowData = { id: e.i, name: e.name, size: e.size, status: 'idle' };
    if (e.dir) row.path = e.dir;
    const reason = failed.get(e.i);
    if (reason) {
      rows.push({ ...row, status: 'failed', reason: RECEIVER_FAIL_TEXT[reason] });
      continue;
    }
    const done = doneSet.has(e.i);
    const checked = s.verify ? s.verified[e.i] : undefined;
    if (done && checked === false) {
      rows.push({ ...row, status: 'failed', reason: MISMATCH });
    } else if (done || finished) {
      rows.push({ ...row, status: 'done', ...(checked === true && { note: VERIFIED }) });
    } else if (!receiving) {
      rows.push(row);
    } else if (!activeSeen && s.progress.writtenBytes < base) {
      activeSeen = true;
      rows.push({
        ...row,
        status: 'active',
        progress: Math.max(0, s.progress.writtenBytes - start) / Math.max(1, e.size),
      });
    } else {
      rows.push({ ...row, status: 'queued' });
    }
  }
  return rows;
}
