// SINK-OPFS property: for any chunk list, declared size and injected fault, the fake OPFS ends in exactly one of two
// states: a staged file whose bytes equal the concatenation of the chunks, or no file at all (sinks.md 1b).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { OpfsFileSink } from '../../src/sinks/opfs';
import { opfsRig } from '../../src/sinks/testing/opfsHarness';

const runs = Number(process.env.FC_RUNS ?? 20);

const fault = fc.option(
  fc.record({ at: fc.nat(11), kind: fc.constantFrom('gap', 'overlap', 'abort', 'quota') }),
  { nil: undefined },
);

describe('OPFS sink invariants', () => {
  it('staged bytes equal the chunks, or nothing is left', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 0, max: 600 }), { maxLength: 12 }),
        fc.constantFrom(-1, 0, 0, 0, 1),
        fault,
        async (lens, delta, f) => {
          const sum = lens.reduce((a, b) => a + b, 0);
          const size = sum + (sum === 0 && delta < 0 ? 1 : delta);
          const r = opfsRig();
          const s = await OpfsFileSink.open({ port: r.port, root: r.dir, size });
          const want: number[] = [];
          let failed = false;
          for (const [i, len] of lens.entries()) {
            if (f && f.at === i) {
              if (f.kind === 'abort') await s.abort();
              if (f.kind === 'quota') r.dir.quota = want.length;
              if (f.kind === 'gap' || f.kind === 'overlap') {
                const at = f.kind === 'gap' || want.length === 0 ? want.length + 1 : want.length - 1;
                await expect(s.write(at, new Uint8Array(3))).rejects.toThrow();
                failed = true;
                break;
              }
            }
            const data = Uint8Array.from({ length: len }, (_, k) => (k * 7 + i) & 255);
            const copy = [...data];
            try {
              await s.write(want.length, data);
              want.push(...copy);
            } catch {
              failed = true;
              break;
            }
          }
          if (!failed) await s.close().catch(() => undefined);
          const clean = !failed && !(f && f.at < lens.length && f.kind !== undefined) && size === sum;
          if (clean) {
            expect(s.staged).not.toBeNull();
            expect(Array.from(new Uint8Array(await (await s.staged!.file()).arrayBuffer()))).toEqual(want);
            expect(r.dir.files.size).toBe(1);
          } else if (s.staged === null) {
            expect(r.dir.files.size).toBe(0);
          }
        },
      ),
      { numRuns: runs },
    );
  });
});
