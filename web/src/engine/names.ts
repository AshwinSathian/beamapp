const ni = (): never => {
  throw new Error('not implemented: ENG-NAMES');
};

/** sinks.md 5 rule 2-3 for one segment. Never returns '' (empty becomes '_'). */
export function sanitizeSegment(seg: string): string {
  return ni();
}
/** sinks.md 5 rule 1 then sanitizeSegment per segment. SinkError('bad_path') on '', '/x', '..', '.', '\\', 'C:'. */
export function splitAndSanitize(path: string): string[] {
  return ni();
}
/** sinks.md 5 rules 4-5. One per transfer. */
export class PathAllocator {
  allocate(segments: string[], kind: 'file' | 'dir'): string[] {
    return ni();
  }
}
