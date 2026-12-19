// FIX-NAMES-SEND (audit E3, sender half): a picked path is offered under a name every receiver accepts, so one
// awkward name cannot fail the transfer.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ManifestAssembler, paginate } from './manifest';
import { PathAllocator, refusedPaths, sendablePath, splitAndSanitize } from './names';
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

  it.each([
    [['x?', 'x_/y'], [], [1]],
    [['x_/y', 'x?'], [], []], // the folder came first: the file is renamed "x_ (1)"
    [['Foo', 'foo/bar'], [], [1]],
    [['a.', 'a/b'], [], [1]],
    [['a.txt'], ['a.txt/sub'], []],
  ])('%j with dirs %j: the receiver would refuse files %j', (files, dirs, want) => {
    const sent = files.map((f) => sendablePath(f) as string);
    expect(refusedPaths(sent, dirs).files).toEqual(want);
  });

  it('a file and an empty folder below it, or a folder path over MAX_PATH_UNITS: the folder is refused', () => {
    expect(refusedPaths(['a'], ['A/b']).dirs).toEqual([0]);
    const long = ['d'.repeat(200), 'e'.repeat(200), 'f'].join('/');
    expect(refusedPaths([], [long]).dirs).toEqual([0]);
    expect(refusedPaths([long], []).files).toEqual([]); // a file that is too long fails alone at the receiver
  });

  it('what is left after the refused entries allocates without a fatal error, as the receiver does it', () => {
    const files = ['x?', 'x_/y', 'Foo', 'foo/bar', 'q\\r', 'q_r'].map((f) => sendablePath(f) as string);
    const dirs = ['foo/bar', 'Q_R/s'];
    const r = refusedPaths(files, dirs);
    const alloc = new PathAllocator();
    files.forEach((p, i) => {
      if (!r.files.includes(i)) alloc.allocate(splitAndSanitize(p), 'file');
    });
    dirs.forEach((p, i) => {
      if (!r.dirs.includes(i)) alloc.allocate(splitAndSanitize(p), 'dir');
    });
  });
});
