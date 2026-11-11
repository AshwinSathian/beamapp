// Pure logic for FileList/FileRow (components.md FileList and FileRow, screens.md 5 "Big lists").
import { formatCount } from './format';

export interface FileRowData {
  id: number;
  name: string;
  /** Folder path shown as the second line for files inside folders. */
  path?: string;
  size: number;
  status: 'idle' | 'queued' | 'active' | 'done' | 'failed';
  /** 0..1, active rows only. */
  progress?: number;
  reason?: string;
  /** A quiet second line for a finished row (read-back: "Verified"). */
  note?: string;
}

const enc = new TextEncoder();
const MAX_EXT_BYTES = 16;

/** Split at the last dot when the stem is non-empty and the extension is at most 16 UTF-8 bytes. */
export function splitName(name: string): { stem: string; ext: string } {
  const i = name.lastIndexOf('.');
  if (i <= 0 || enc.encode(name.slice(i)).length > MAX_EXT_BYTES) return { stem: name, ext: '' };
  return { stem: name.slice(0, i), ext: name.slice(i) };
}

/** Rows kept before the active one while sending (screens.md 5). */
export const WINDOW_LEAD = 20;

/**
 * The slice of rows to render. Before sending the first `max`; while sending it starts WINDOW_LEAD rows before
 * the active row (or the next queued one) and never leaves the last `max` rows short.
 */
export function listWindow(rows: readonly { status: FileRowData['status'] }[], max: number) {
  const total = rows.length;
  let anchor = rows.findIndex((r) => r.status === 'active');
  if (anchor < 0) anchor = rows.findIndex((r) => r.status === 'queued');
  const start = anchor < 0 ? 0 : Math.max(0, Math.min(anchor - WINDOW_LEAD, total - max));
  const end = Math.min(total, start + max);
  return { start, end, earlier: start, more: total - end };
}

// copy.md files.earlier and send.review.more: the count is a numeral, so one and other read the same.
export const earlierText = (n: number) => `${formatCount(n)} earlier`;
export const moreText = (n: number) => `and ${formatCount(n)} more`;

/** Spoken status; copy.md has no keys for these words (Q55). */
const STATUS_WORD = {
  idle: '',
  queued: 'waiting',
  active: 'in progress',
  done: 'done',
  failed: 'failed',
} as const;
export const rowLabel = (r: FileRowData, size: string) =>
  [r.name, size, STATUS_WORD[r.status], r.status === 'failed' ? r.reason : '', r.note ?? '']
    .filter(Boolean)
    .join(', ');
