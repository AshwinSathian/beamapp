// FIX-READFAIL-CHANGED (owner-changes 6, engine.md 3 rule 2): a rejected read is `unreadable` unless a stat()
// right after it shows the file changed; then it is `changed` (WebKit rejects reads of an edited File and
// reports the new lastModified).
import { describe, expect, it } from 'vitest';
import { P } from './params';
import { patternBytes } from './testing/loopback';
import { runTransfer } from './testing/transfer';

const C = P.frame.chunkPlaintext;

describe('sender: rejected read after the file changed', () => {
  it('is reported as changed when stat shows the change', async () => {
    const r = await runTransfer({
      files: [patternBytes(3 * C, 1), patternBytes(10, 2)],
      sourceOpts: [{ mutateAfterReads: 1, failReadAt: C + 5 }],
    });
    expect(r.fileFailedSender.get(0)).toBe('changed');
    expect(r.fileFailedReceiver.get(0)).toBe('changed');
    expect(r.fileDone).toEqual([1]);
  });

  it('stays unreadable when stat shows no change', async () => {
    const r = await runTransfer({
      files: [patternBytes(3 * C, 1), patternBytes(10, 2)],
      sourceOpts: [{ failReadAt: C + 5 }],
    });
    expect(r.fileFailedSender.get(0)).toBe('unreadable');
    expect(r.fileDone).toEqual([1]);
  });
});
