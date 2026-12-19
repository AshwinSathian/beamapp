// FIX-ROWS: building receiver rows is linear in the number of files (audit N7: 539 ms per call at 100k files).
import { describe, expect, it } from 'vitest';
import { receiverRows } from './receiverRows';
import type { ReceiveEntry } from './receiver.deps';

describe('receiverRows at scale', () => {
  it('200k files, half done, builds in linear time', () => {
    const n = 200_000;
    const entries = Array.from({ length: n }, (_, i) => ({
      kind: 'file',
      i,
      name: `f${i}`,
      size: 1,
    })) as unknown as ReceiveEntry[];
    const doneFiles = Array.from({ length: n / 2 }, (_, i) => i);
    const t0 = performance.now();
    const rows = receiverRows(entries, {
      phase: 'receiving',
      progress: { writtenBytes: n / 2, totalBytes: n },
      doneFiles,
      failedFiles: [],
      verified: {},
      verify: false,
    });
    const ms = performance.now() - t0;
    expect(rows).toHaveLength(n);
    expect(rows[n / 2 - 1]!.status).toBe('done');
    expect(rows[n / 2]!.status).toBe('active');
    expect(ms).toBeLessThan(500); // quadratic scan: seconds; linear: tens of ms
  });
});
