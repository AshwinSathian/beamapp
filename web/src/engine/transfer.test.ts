// ENG-SENDER + ENG-RECEIVER behaviour, end to end over the loopback (engine.md 3-6, 8; protocol.md 5).
// Uses testing/transfer.ts. Files are written to MemoryFileSink; sources are MemorySourceFile.
import { blake3 } from 'hash-wasm';
import { describe, expect, it } from 'vitest';
import { openCtrl } from './aead';
import { ProtocolError, SinkError } from './errors';
import { P } from './params';
import { patternBytes } from './testing/loopback';
import { runTransfer, type TransferResult } from './testing/transfer';
import { vectorKeySchedule } from './testing/vectors';

const C = P.frame.chunkPlaintext;

function expectDelivered(r: TransferResult, idx: number[]) {
  for (const i of idx) {
    expect(r.sinks[i]?.bytes(), `file ${i} bytes`).toEqual(r.sources[i]!.original());
    expect(r.sinks[i]?.closed, `file ${i} closed`).toBe(true);
    expect(r.sinks[i]?.violations, `file ${i} sink contract`).toEqual([]);
  }
}

describe('happy path', () => {
  it('sends files of 0, 1, C-1, C, C+1 and 3C+7 bytes byte-exactly', async () => {
    const sizes = [0, 1, C - 1, C, C + 1, 3 * C + 7];
    const r = await runTransfer({ files: sizes.map((n, k) => patternBytes(n, k + 1)) });
    expect(r.senderErrors).toEqual([]);
    expect(r.receiverErrors).toEqual([]);
    expect(r.senderDone && r.receiverDone).toBe(true);
    expectDelivered(
      r,
      sizes.map((_, k) => k),
    );
    expect(r.fileDone).toEqual([0, 1, 2, 3, 4, 5]);
    expect(r.nonceReuse).toEqual([]);
    expect(r.sender.state).toBe('done');
  });

  it('manifest lists files in fileIdx order, then empty dirs', async () => {
    const r = await runTransfer({ files: [patternBytes(5, 1), patternBytes(6, 2)], dirs: ['dir/empty'] });
    expect(r.manifest?.entries.map((e) => [e.i, e.kind, e.path])).toEqual([
      [0, 'file', 'dir/f0.bin'],
      [1, 'file', 'dir/f1.bin'],
      [2, 'dir', 'dir/empty'],
    ]);
    expect(r.manifest?.totalBytes).toBe(11);
  });

  it('text-only send: receiver gets the text and done, no accept needed', async () => {
    const r = await runTransfer({ files: [], text: 'hello 👋', respond: 'none' });
    expect(r.texts).toEqual(['hello 👋']);
    expect(r.receiverDone).toBe(true);
    expect(r.senderDone).toBe(true);
  });

  it('verify: done carries BLAKE3 digests of each file', async () => {
    const files = [patternBytes(C + 3, 9), patternBytes(10, 10)];
    const r = await runTransfer({ files, verify: true });
    expect(r.digests?.map((d) => d.fileIdx)).toEqual([0, 1]);
    for (const d of r.digests ?? [])
      expect(Buffer.from(d.blake3).toString('hex')).toBe(await blake3(files[d.fileIdx]!));
  });

  it('without verify, done carries no digests', async () => {
    const r = await runTransfer({ files: [patternBytes(10, 1)] });
    expect(r.receiverDone).toBe(true);
    expect(r.digests).toBeUndefined();
  });
});

describe('consent', () => {
  it('nothing is sent before accept', async () => {
    const r = await runTransfer({ files: [patternBytes(3 * C, 1)], respond: 'none' });
    expect(r.manifest?.complete).toBe(true);
    expect(r.pairs[0]!.deliveredLog.filter((d) => d.to === 'b' && d.frame[1] === 1)).toHaveLength(0);
    expect(r.senderDone).toBe(false);
  });
  it('decline: no data frames, nothing done', async () => {
    const r = await runTransfer({ files: [patternBytes(3 * C, 1)], respond: 'decline' });
    expect(r.pairs[0]!.deliveredLog.filter((d) => d.to === 'b' && d.frame[1] === 1)).toHaveLength(0);
    expect(r.receiverDone).toBe(false);
    expect(r.fileDone).toEqual([]);
  });
});

describe('flow control', () => {
  it('a slow sink never lets more than windowChunks frames pile up at the receiver', async () => {
    const r = await runTransfer({
      files: [patternBytes(P.transfer.windowChunks * C + 20 * C, 3)],
      sinkOpts: { delay: () => new Promise((res) => setTimeout(res, 0)) },
      timeoutMs: 60_000,
    });
    expect(r.receiverDone).toBe(true);
    expect(r.maxBacklog).toBeLessThanOrEqual(P.transfer.windowChunks);
    expectDelivered(r, [0]);
  });
});

describe('faults', () => {
  it('duplicate frames are dropped; content is exact', async () => {
    const r = await runTransfer({ files: [patternBytes(4 * C, 1)], plans: [{ duplicate: [2, 3, 5] }] });
    expect(r.receiverErrors).toEqual([]);
    expectDelivered(r, [0]);
  });

  it('a reordered frame is a protocol error (gap); the file is never reported done', async () => {
    const r = await runTransfer({
      files: [patternBytes(6 * C, 1)],
      plans: [{ reorder: [4] }],
      maxReconnects: 0,
    });
    expect(r.receiverErrors.some((e) => e instanceof ProtocolError && e.code === 'gap')).toBe(true);
    expect(r.fileDone).toEqual([]);
    expect(r.receiverDone).toBe(false);
  });

  it('a corrupted data frame fails authentication; never done', async () => {
    const r = await runTransfer({
      files: [patternBytes(3 * C, 1)],
      plans: [{ corrupt: [{ ordinal: 4, byte: 100 }] }],
      maxReconnects: 0,
    });
    expect(r.receiverErrors.some((e) => e instanceof ProtocolError && e.code === 'auth_failed')).toBe(true);
    expect(r.fileDone).toEqual([]);
  });

  it('truncation (frames stop, channel stays open): never done', async () => {
    const r = await runTransfer({ files: [patternBytes(5 * C, 1)], plans: [{ truncateAfterFrames: 3 }] });
    expect(r.receiverDone).toBe(false);
    expect(r.fileDone).toEqual([]);
    expect(r.sinks[0]?.closed ?? false).toBe(false);
  });

  it('reconnect mid-file resumes at the receiver position under a new epoch', async () => {
    const r = await runTransfer({
      files: [patternBytes(8 * C + 11, 1), patternBytes(2 * C, 2)],
      plans: [{ dropAfterFrames: 6 }],
    });
    expect(r.pairs.length).toBe(2);
    expect(r.senderErrors).toEqual([]);
    expect(r.receiverErrors).toEqual([]);
    expectDelivered(r, [0, 1]);
    expect(r.nonceReuse).toEqual([]);
    const last = r.deliveredEpochs.at(-1)!;
    expect(last).toBeGreaterThanOrEqual(1);
    expect(r.deliveredEpochs).toEqual([...r.deliveredEpochs].sort((a, b) => a - b));
  });

  it('two reconnects: epochs strictly increase, no nonce reuse', async () => {
    const r = await runTransfer({
      files: [patternBytes(10 * C, 4)],
      plans: [{ dropAfterFrames: 4 }, { dropAfterFrames: 5 }],
    });
    expectDelivered(r, [0]);
    expect(new Set(r.deliveredEpochs).size).toBeGreaterThanOrEqual(3);
    expect(r.nonceReuse).toEqual([]);
  });
});

describe('file failures', () => {
  it('a source that changes mid-send fails that file only (changed); others complete', async () => {
    const r = await runTransfer({
      files: [patternBytes(P.transfer.sourceRecheckChunks * C + 5 * C, 1), patternBytes(C, 2)],
      sourceOpts: [{ mutateAfterReads: 3 }],
      timeoutMs: 60_000,
    });
    expect(r.fileFailedSender.get(0)).toBe('changed');
    expect(r.fileFailedReceiver.get(0)).toBe('changed');
    expect(r.fileDone).toEqual([1]);
    expect(r.sinks[0]?.aborted).toBe(true);
    expectDelivered(r, [1]);
    expect(r.receiverDone).toBe(true);
  });

  it('an unreadable source fails that file (unreadable)', async () => {
    const r = await runTransfer({
      files: [patternBytes(3 * C, 1), patternBytes(10, 2)],
      sourceOpts: [{ failReadAt: C + 5 }],
    });
    expect(r.fileFailedSender.get(0)).toBe('unreadable');
    expect(r.fileFailedReceiver.get(0)).toBe('unreadable');
    expect(r.fileDone).toEqual([1]);
  });

  it('a sink write failure is reported as write_failed and is fatal', async () => {
    const r = await runTransfer({ files: [patternBytes(3 * C, 1)], sinkOpts: { failAtWrite: 1 } });
    expect(r.fileFailedReceiver.get(0)).toBe('write_failed');
    expect(r.fileDone).toEqual([]);
    expect(r.receiverDone).toBe(false);
  });

  // engine.md 3 rule 2: stat() also runs before sealing the final chunk of each file.
  it('a change between periodic rechecks is caught before the final chunk', async () => {
    const r = await runTransfer({ files: [patternBytes(4 * C, 1)], sourceOpts: [{ mutateAfterReads: 1 }] });
    expect(r.fileFailedSender.get(0)).toBe('changed');
    expect(r.fileDone).toEqual([]);
    expect(r.receiverDone).toBe(true); // the session ends; the file is reported failed, not done
  });

  it('a change detected on resume (while disconnected) fails the file, not a mixed result', async () => {
    const r = await runTransfer({
      files: [patternBytes(6 * C, 1)],
      sourceOpts: [{ mutateAfterReads: 4 }],
      plans: [{ dropAfterFrames: 5 }],
    });
    expect(r.fileFailedSender.get(0)).toBe('changed');
    expect(r.fileDone).toEqual([]);
  });
});

describe('session end and per-file failures (engine.md 3 rules 4-5, 4 rules 3 and 6)', () => {
  it("the receiver's final ack is ack{fileIdx: fileCount, next: 0}", async () => {
    const r = await runTransfer({ files: [patternBytes(C + 1, 1), patternBytes(5, 2)] });
    expect(r.senderDone && r.receiverDone).toBe(true);
    const key = vectorKeySchedule().keys['ctrl/r2s'];
    const fromReceiver = r.pairs.flatMap((p) => p.sentLog.filter((x) => x.from === 'b').map((x) => x.frame));
    const msgs = [];
    for (const fr of fromReceiver) msgs.push((await openCtrl(key, 2, fr, 0n)).msg as any);
    const acks = msgs.filter((m) => m.type === 'ack');
    expect(acks.at(-1)).toEqual({ type: 'ack', fileIdx: 2, next: 0 });
  });

  it('a file the receiver cannot take (too_large_for_sink) is skipped; the rest completes', async () => {
    const r = await runTransfer({
      files: [patternBytes(3 * C, 1), patternBytes(10, 2)],
      refuseSinks: [0],
    });
    expect(r.fileFailedReceiver.get(0)).toBe('too_large_for_sink');
    expect(r.fileFailedSender.get(0)).toBe('too_large_for_sink');
    expect(r.fileDone).toEqual([1]);
    expectDelivered(r, [1]);
    expect(r.senderDone && r.receiverDone).toBe(true);
    expect(r.receiverErrors).toEqual([]);
  });

  it('a failed file whose sink cannot drop written bytes (zip) ends the session with write_failed', async () => {
    const r = await runTransfer({
      files: [patternBytes(4 * C, 1), patternBytes(10, 2)],
      sourceOpts: [{ mutateAfterReads: 1 }],
      sinkOpts: { abortFailsAfterWrite: true },
      maxReconnects: 0,
    });
    expect(r.receiverErrors.some((e) => e instanceof SinkError && e.code === 'write_failed')).toBe(true);
    expect(r.fileDone).not.toContain(1);
    expect(r.receiverDone).toBe(false);
    expect(r.sender.state).toBe('cancelled');
  });
});

describe('reconnects before accept and re-handshake (engine.md 6)', () => {
  it.each([1, 2, 3])(
    'drop after %i frames (offer not yet accepted): offer repeats, text arrives once',
    async (n) => {
      const r = await runTransfer({
        files: [patternBytes(2 * C, 1)],
        text: 'note',
        plans: [{ dropAfterFrames: n }],
      });
      expect(r.senderErrors).toEqual([]);
      expect(r.receiverErrors).toEqual([]);
      expect(r.texts).toEqual(['note']);
      expectDelivered(r, [0]);
      expect(r.senderDone && r.receiverDone).toBe(true);
    },
  );

  it('a re-run handshake (new key schedule) continues from the receiver position without nonce reuse', async () => {
    const r = await runTransfer({
      files: [patternBytes(8 * C, 1)],
      plans: [{ dropAfterFrames: 6 }],
      newKeysOnAttempt: [1],
    });
    expect(r.senderErrors).toEqual([]);
    expect(r.receiverErrors).toEqual([]);
    expectDelivered(r, [0]);
    expect(r.nonceReuse).toEqual([]);
    expect(r.deliveredEpochs.at(-1)).toBe(0); // epoch restarts under new keys
  });
});

describe('cancel', () => {
  it('sender cancel stops the transfer; receiver aborts and never reports done', async () => {
    const r = await runTransfer({
      files: [patternBytes(40 * C, 1)],
      onData: (n, sender) => n === 3 && sender.cancel(),
      maxReconnects: 0,
    });
    expect(r.sender.state).toBe('cancelled');
    expect(r.receiverDone).toBe(false);
    expect(r.fileDone).toEqual([]);
    expect(r.sinks[0]?.aborted).toBe(true);
  });

  // engine.md 4: the receiver aborts its open sink on its own cancel too.
  it('receiver cancel reaches the sender', async () => {
    const r = await runTransfer({
      files: [patternBytes(40 * C, 1)],
      onData: (n, _s, receiver) => n === 3 && receiver.cancel(),
      maxReconnects: 0,
    });
    expect(r.sender.state).toBe('cancelled');
    expect(r.senderDone).toBe(false);
    expect(r.sinks[0]?.aborted).toBe(true);
  });
});
