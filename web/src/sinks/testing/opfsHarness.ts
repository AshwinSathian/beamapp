// Page port + store over a fake OPFS directory, wired like a worker. Used by the opfs tests.
import { OpfsStore, serveStore } from '../opfsStore';
import { FakeOpfsDir } from './opfsFake';
import { portPair } from './fakePort';

/** `held` stands in for the Web Locks other tabs (and this one) hold: a held name is never swept. */
export function opfsRig(shared?: { dir: FakeOpfsDir; held: Set<string> }) {
  const dir = shared?.dir ?? new FakeOpfsDir();
  const held = shared?.held ?? new Set<string>();
  const [page, worker] = portPair();
  serveStore(
    worker,
    new OpfsStore(
      () => Promise.resolve(dir),
      (name, fn) => (held.has(name) ? Promise.resolve() : fn()),
    ),
  );
  const lock = (name: string): Promise<() => void> => {
    held.add(name);
    return Promise.resolve(() => {
      held.delete(name);
    });
  };
  return { dir, held, port: page, lock };
}

export const bytes = (n: number, seed = 1): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) % 256);
