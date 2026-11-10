import { ProtocolError } from './errors';
import { b64uDecode } from './bytes';
import type { CtrlManifest, ManifestEntry, ManifestFileEntry } from './messages';
import { P } from './params';

const enc = new TextEncoder();
const byteLen = (s: string) => enc.encode(s).length;
const bad = (): never => {
  throw new ProtocolError('bad_manifest');
};

/** Pages respecting manifest.pageMaxEntries and manifest.pageMaxBytes (UTF-8 of JSON.stringify(page)). */
export function paginate(entries: ManifestEntry[]): CtrlManifest[] {
  // Page numbers are unknown while filling; the page count is at most the entry count, so using it for both
  // page and pages can only over-estimate, and every real page fits.
  const ph = Math.max(1, entries.length);
  const base = byteLen(JSON.stringify({ type: 'manifest', page: ph, pages: ph, entries: [] }));
  const groups: ManifestEntry[][] = [[]];
  let bytes = base;
  for (const e of entries) {
    const n = byteLen(JSON.stringify(e));
    let cur = groups[groups.length - 1] as ManifestEntry[];
    const add = n + (cur.length ? 1 : 0);
    if (cur.length && (cur.length >= P.manifest.pageMaxEntries || bytes + add > P.manifest.pageMaxBytes)) {
      groups.push((cur = []));
      bytes = base;
    }
    bytes += n + (cur.length ? 1 : 0);
    if (bytes > P.manifest.pageMaxBytes) bad(); // one entry alone does not fit
    cur.push(e);
  }
  return groups.map((g, page) => ({ type: 'manifest', page, pages: groups.length, entries: g }));
}

/** Limits that must hold before any entry reaches PathAllocator (renamed-chain cost grows with name length). */
function checkPath(raw: string): void {
  // PathAllocator works on NFC (protocol.md 5.1), so measure what it will see.
  const path = raw.normalize('NFC');
  if (byteLen(path) > P.manifest.maxPathBytes) bad();
  const segs = path.split('/');
  if (segs.length > P.manifest.maxDepth) bad();
  for (const s of segs) if (byteLen(s) > P.manifest.maxNameBytes) bad();
}

function checkEntry(e: ManifestEntry): void {
  if (!Number.isSafeInteger(e.i) || typeof e.path !== 'string') bad();
  checkPath(e.path);
  if (e.kind === 'dir') return;
  if (!Number.isSafeInteger(e.size) || e.size < 0 || e.size > P.manifest.maxFileSize) bad();
  let id: Uint8Array | undefined;
  try {
    id = b64uDecode(e.id);
  } catch {
    bad();
  }
  if (id?.length !== 16) bad();
}

export class ManifestAssembler {
  #entries: ManifestEntry[] = [];
  #files: ManifestFileEntry[] = [];
  #total = 0;
  #pages = 0; // declared page count, 0 until the first page
  #next = 0; // next expected page

  /** ProtocolError('bad_manifest') on page order, limits, duplicate or non-contiguous index. */
  add(page: CtrlManifest): void {
    const { entries } = page;
    if (this.complete) bad();
    if (!Array.isArray(entries) || entries.length > P.manifest.pageMaxEntries) bad();
    if (!Number.isSafeInteger(page.page) || !Number.isSafeInteger(page.pages) || page.pages < 1) bad();
    // An empty page exists only for a zero-entry single-page manifest; bounds the pages an attacker can declare.
    if (page.pages > Math.max(1, P.manifest.maxEntries) || (page.pages > 1 && entries.length === 0)) bad();
    if (page.page !== this.#next || (this.#pages !== 0 && page.pages !== this.#pages)) bad();
    if (byteLen(JSON.stringify(page)) > P.manifest.pageMaxBytes) bad();
    if (this.#entries.length + entries.length > P.manifest.maxEntries) bad();
    // Validate the whole page before mutating, so a rejected page leaves the assembler unchanged.
    let i = this.#entries.length;
    let sawDir = this.#entries.length > 0 && this.#entries[this.#entries.length - 1]?.kind === 'dir';
    let total = this.#total;
    for (const e of entries) {
      checkEntry(e);
      if (e.i !== i++) bad();
      if (e.kind === 'dir') sawDir = true;
      else {
        if (sawDir) bad(); // files first, then directories (engine.md 3 step 1)
        total += e.size;
        if (!Number.isSafeInteger(total)) bad();
      }
    }
    for (const orig of entries) {
      const e = Object.freeze({ ...orig }) as ManifestEntry; // own copy: caller mutation cannot alter us
      this.#entries.push(e);
      if (e.kind === 'file') this.#files.push(e);
    }
    this.#total = total;
    this.#pages = page.pages;
    this.#next++;
  }
  get complete(): boolean {
    return this.#pages !== 0 && this.#next === this.#pages;
  }
  get entries(): readonly ManifestEntry[] {
    return this.#entries;
  }
  /** Files only, in fileIdx order. */
  get files(): readonly ManifestFileEntry[] {
    return this.#files;
  }
  get totalBytes(): number {
    return this.#total;
  }
}
