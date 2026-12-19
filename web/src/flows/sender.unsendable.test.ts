// FIX-UNSENDABLE-COPY (copy.md files.unsendable): a readable file left out because the receiver would refuse its
// name is not shown as "Couldn't be read".
import { beforeAll, describe, expect, it } from 'vitest';
import { P } from '../engine/params';

beforeAll(() => {
  (globalThis as unknown as { $state: <T>(x: T) => T }).$state = (x) => x;
});

const hang = new Promise<never>(() => undefined);
const noop = () => undefined;
const file = (name: string) => new File(['x'], name);

async function session() {
  const { SenderSession } = await import('./sender.session.svelte');
  return new SenderSession({
    api: { createSlot: () => hang, turn: () => hang },
    origin: 'https://beam.example',
    build: 'test',
    label: 'L',
    webrtc: true,
    newWorker: () => ({
      rpc: { call: () => hang, emit: noop, on: noop, close: noop } as never,
      terminate: noop,
    }),
    newSignalling: () => {
      throw new Error('unused');
    },
  } as never);
}

describe('SenderSession unsendable rows', () => {
  it('keeps unreadable and unsendable apart, each once', async () => {
    const s = await session();
    const deep = Array.from({ length: P.manifest.maxDepth + 1 }, () => 'd').join('/') + '/f.txt';
    s.add(
      [
        { path: 'ok.txt', file: file('ok.txt') },
        { path: deep, file: file('f.txt') },
      ],
      [],
      ['locked.txt'],
    );
    s.add([{ path: deep, file: file('f.txt') }], [], ['locked.txt']);
    expect(s.unreadable).toEqual(['locked.txt']);
    expect(s.unsendable).toEqual([deep]);
    expect(s.fileItems.map((f) => f.path)).toEqual(['ok.txt']);
  });

  it('a name clash with a folder is unsendable, not unreadable', async () => {
    const s = await session();
    s.add([
      { path: 'Foo', file: file('Foo') },
      { path: 'foo/bar', file: file('bar') },
    ]);
    expect(s.unreadable).toEqual([]);
    expect(s.unsendable.length).toBe(1);
  });
});
