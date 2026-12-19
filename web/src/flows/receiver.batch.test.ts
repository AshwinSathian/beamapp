// FIX-DONE-BATCH (audit N7): fileDone events reach the reducer in batches; the reducer handles a batch in one
// copy, keeps order and drops repeats.
import { describe, expect, it } from 'vitest';
import { initialReceiverState, receiverReducer, type ReceiverState } from './receiver';

const receiving = (): ReceiverState => ({
  ...initialReceiverState({ slotId: 'S'.repeat(22), linkValid: true, inAppBrowser: false }),
  phase: 'receiving',
});

describe('receiverReducer filesDone', () => {
  it('appends a batch in order, skipping files already done and repeats inside the batch', () => {
    let s = receiverReducer(receiving(), { type: 'fileDone', fileIdx: 2 }).state;
    s = receiverReducer(s, { type: 'filesDone', fileIdxs: [0, 2, 1, 0, 3] }).state;
    expect(s.doneFiles).toEqual([2, 0, 1, 3]);
  });

  it('a batch of nothing new returns the same state', () => {
    const s = receiverReducer(receiving(), { type: 'filesDone', fileIdxs: [4] }).state;
    expect(receiverReducer(s, { type: 'filesDone', fileIdxs: [4, 4] }).state).toBe(s);
  });

  it('is ignored outside receiving', () => {
    const s = initialReceiverState({ slotId: 'S'.repeat(22), linkValid: true, inAppBrowser: false });
    expect(receiverReducer(s, { type: 'filesDone', fileIdxs: [0] }).state).toBe(s);
  });

  it('100k files in batches of 250 stay fast (linear in batches, not per file)', () => {
    let s = receiving();
    const t0 = performance.now();
    for (let b = 0; b < 400; b++)
      s = receiverReducer(s, {
        type: 'filesDone',
        fileIdxs: Array.from({ length: 250 }, (_, i) => b * 250 + i),
      }).state;
    expect(s.doneFiles.length).toBe(100_000);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('filesDone after a direct cancel or error (security review F3)', () => {
  it('still counts files finished before the cancel', () => {
    let s = receiverReducer(receiving(), { type: 'fileDone', fileIdx: 0 }).state;
    s = receiverReducer(s, { type: 'cancel' }).state;
    expect(s.phase).toBe('cancelled');
    s = receiverReducer(s, { type: 'filesDone', fileIdxs: [1, 2] }).state;
    expect(s.doneFiles).toEqual([0, 1, 2]);
  });

  it('after an error too, with no effects', () => {
    const f = receiverReducer(receiving(), { type: 'error', code: 'unexpected' }).state;
    const r = receiverReducer(f, { type: 'filesDone', fileIdxs: [3] });
    expect(r.state.doneFiles).toEqual([3]);
    expect(r.effects).toEqual([]);
  });
});
