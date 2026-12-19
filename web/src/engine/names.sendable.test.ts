// FIX-NAMES-SEND (audit E3, sender half): a picked path is offered under a name every receiver accepts, so one
// awkward name cannot fail the transfer.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ManifestAssembler, paginate } from './manifest';
import { sendablePath, splitAndSanitize } from './names';
import { P } from './params';

const ID = 'AAAAAAAAAAAAAAAAAAAAAA';
/** What the receiver does with an offered path: the manifest limits, then sinks.md 5 rule 1. */
function receivable(path: string): void {
  new ManifestAssembler().add(paginate([{ i: 0, kind: 'file', id: ID, path, size: 0 }])[0] as never);
  splitAndSanitize(path);
}

describe('sendablePath', () => {
  it.each([
    ['A:B test.txt', 'A_B test.txt'], // a Finder "/" reaches the browser as ":"
    ['C:/x.txt', 'C_/x.txt'],
    ['dir/a\\b.txt', 'dir/a_b.txt'],
    ['./..', '_/_'],
    ['Photos/Alfama/a.jpg', 'Photos/Alfama/a.jpg'],
  ])('%s is offered as %s', (raw, want) => {
    expect(sendablePath(raw)).toBe(want);
    receivable(want);
  });

  it('a name over maxNameBytes is shortened, keeping its extension', () => {
    const p = sendablePath('é'.repeat(150) + '.txt') as string;
    expect(new TextEncoder().encode(p).length).toBeLessThanOrEqual(P.manifest.maxNameBytes);
    expect(p.endsWith('.txt')).toBe(true);
    receivable(p);
  });

  it('a path over maxPathBytes or maxDepth cannot be offered', () => {
    expect(sendablePath('d/'.repeat(P.manifest.maxDepth) + 'd')).toBeNull();
    expect(sendablePath(Array(10).fill('n'.repeat(120)).join('/'))).toBeNull();
  });

  it('any picked path is either refused or receivable, and sanitising it again changes nothing', () => {
    const seg = fc.oneof(
      fc.string({ unit: 'binary', maxLength: 300 }),
      fc.constantFrom('', '.', '..', 'C:', 'con', 'a\\b', ' x. ', '\u202e'),
    );
    fc.assert(
      fc.property(fc.array(seg, { minLength: 1, maxLength: 6 }), (segs) => {
        const p = sendablePath(segs.join('/'));
        if (p === null) return;
        receivable(p);
        expect(sendablePath(p)).toBe(p);
      }),
      { numRuns: 2000 },
    );
  });
});
