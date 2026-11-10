import type { CtrlManifest, ManifestEntry, ManifestFileEntry } from './messages';

const ni = (): never => {
  throw new Error('not implemented: ENG-MANIFEST');
};

/** Pages respecting manifest.pageMaxEntries and manifest.pageMaxBytes (UTF-8 of JSON.stringify(page)). */
export function paginate(entries: ManifestEntry[]): CtrlManifest[] {
  return ni();
}

export class ManifestAssembler {
  /** ProtocolError('bad_manifest') on page order, limits, duplicate or non-contiguous index. */
  add(page: CtrlManifest): void {
    ni();
  }
  get complete(): boolean {
    return ni();
  }
  get entries(): readonly ManifestEntry[] {
    return ni();
  }
  /** Files only, in fileIdx order. */
  get files(): readonly ManifestFileEntry[] {
    return ni();
  }
  get totalBytes(): number {
    return ni();
  }
}
