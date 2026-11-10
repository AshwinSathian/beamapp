// Property tests for engine.md section 8 invariants (ENG-SENDER + ENG-RECEIVER), over the loopback harness.
// Run: npm run test:property. Set FC_RUNS to raise the run count locally (default 20 keeps CI fast).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { P } from '../../src/engine/params';
import { patternBytes, type FaultPlan } from '../../src/engine/testing/loopback';
import { runTransfer } from '../../src/engine/testing/transfer';

const C = P.frame.chunkPlaintext;
const runs = Number(process.env.FC_RUNS ?? 20);

const size = fc.oneof(
  fc.constantFrom(0, 1, C - 1, C, C + 1, 2 * C, 2 * C + 1),
  fc.integer({ min: 0, max: 3 * C }),
);
const files = fc.array(size, { minLength: 0, maxLength: 5 });
const benignPlan: fc.Arbitrary<FaultPlan> = fc.record(
  {
    dropAfterFrames: fc.integer({ min: 1, max: 12 }),
    duplicate: fc.uniqueArray(fc.integer({ min: 0, max: 15 }), { maxLength: 4 }),
  },
  { requiredKeys: [] },
);

describe('engine invariants', () => {
  it('bytes equal, offsets contiguous, no nonce reuse, bounded backlog, under drops and duplicates', async () => {
    await fc.assert(
      fc.asyncProperty(files, fc.array(benignPlan, { maxLength: 3 }), async (sizes, plans) => {
        const r = await runTransfer({
          files: sizes.map((n, k) => patternBytes(n, k + 7)),
          ...(sizes.length === 0 ? { text: 'only text' } : {}),
          plans,
          maxReconnects: plans.length + 1,
        });
        expect(r.senderErrors).toEqual([]);
        expect(r.receiverErrors).toEqual([]);
        expect(r.senderDone && r.receiverDone).toBe(true);
        sizes.forEach((_, i) => {
          expect(r.sinks[i]!.bytes()).toEqual(r.sources[i]!.original());
          expect(r.sinks[i]!.violations).toEqual([]);
          expect(r.sinks[i]!.closed).toBe(true);
        });
        expect(r.fileDone).toEqual(sizes.map((_, i) => i));
        expect(r.nonceReuse).toEqual([]);
        expect(r.maxBacklog).toBeLessThanOrEqual(P.transfer.windowChunks);
      }),
      { numRuns: runs },
    );
  });

  it('truncation, corruption and reordering never produce a done file with wrong content', async () => {
    const hostile: fc.Arbitrary<FaultPlan> = fc.oneof(
      fc.record({ truncateAfterFrames: fc.integer({ min: 0, max: 10 }) }),
      fc.record({
        corrupt: fc.array(
          fc.record({ ordinal: fc.integer({ min: 0, max: 10 }), byte: fc.integer({ min: 0, max: 200 }) }),
          { minLength: 1, maxLength: 2 },
        ),
      }),
      fc.record({ reorder: fc.array(fc.integer({ min: 1, max: 10 }), { minLength: 1, maxLength: 2 }) }),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(size, { minLength: 1, maxLength: 4 }), hostile, async (sizes, plan) => {
        const r = await runTransfer({
          files: sizes.map((n, k) => patternBytes(n, k + 3)),
          plans: [plan],
          maxReconnects: 0,
          timeoutMs: 20_000,
        });
        for (const i of r.fileDone) expect(r.sinks[i]!.bytes()).toEqual(r.sources[i]!.original());
        for (const s of r.sinks) if (s) expect(s.violations).toEqual([]);
        expect(r.nonceReuse).toEqual([]);
      }),
      { numRuns: runs },
    );
  });

  it('a file that changes is reported failed, never done', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 6 }),
        fc.integer({ min: 1, max: 5 }),
        async (chunks, after) => {
          const r = await runTransfer({
            files: [patternBytes(chunks * C, 1), patternBytes(100, 2)],
            sourceOpts: [{ mutateAfterReads: Math.min(after, chunks - 1) }],
          });
          expect(r.fileDone).not.toContain(0);
          expect(r.fileFailedSender.get(0)).toBe('changed');
          expect(r.fileDone).toContain(1);
        },
      ),
      { numRuns: Math.max(5, Math.floor(runs / 2)) },
    );
  });
});
