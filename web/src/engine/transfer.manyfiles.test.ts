// ENG-TRANSFER Review Focus 3: thousands of tiny files must neither stall nor lose bytes (plan step 2).
import { describe, expect, it } from 'vitest';
import { patternBytes } from './testing/loopback';
import { runTransfer } from './testing/transfer';

describe('many small files', () => {
  it('delivers 2,000 files of 1 KiB byte-exactly in under 10 s', async () => {
    const t0 = Date.now();
    const r = await runTransfer({
      files: Array.from({ length: 2000 }, (_, k) => patternBytes(1024, k + 1)),
      timeoutMs: 60_000,
    });
    const elapsed = Date.now() - t0;
    expect(r.senderErrors).toEqual([]);
    expect(r.receiverErrors).toEqual([]);
    expect(r.senderDone && r.receiverDone).toBe(true);
    expect(r.fileDone).toEqual(Array.from({ length: 2000 }, (_, k) => k));
    for (let k = 0; k < 2000; k++) {
      expect(r.sinks[k]?.bytes()).toEqual(r.sources[k]?.original());
      expect(r.sinks[k]?.violations).toEqual([]);
    }
    expect(r.nonceReuse).toEqual([]);
    // settle() waits 150 ms of quiet after the last change, so the budget has that much slack built in.
    expect(elapsed).toBeLessThan(10_000);
  }, 60_000);
});
