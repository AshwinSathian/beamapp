// FIX-WORKER-DEAD: a crashed worker must end the session with an error, never leave calls pending (audit E4).
import { describe, expect, it } from 'vitest';
import { RpcPeer, watchWorker, type RpcPort } from './rpc';

class DeadWorker implements RpcPort {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  posted = 0;
  readonly #l = new Map<string, (() => void)[]>();
  postMessage(): void {
    this.posted++;
  }
  addEventListener(t: string, cb: () => void): void {
    this.#l.set(t, [...(this.#l.get(t) ?? []), cb]);
  }
  fire(t: string): void {
    for (const cb of this.#l.get(t) ?? []) cb();
  }
}

type M = { work: { params: null; result: number } };
type E = { error: { kind: string; code: string } };

describe('watchWorker', () => {
  it.each(['error', 'messageerror'])('worker %s rejects pending calls and raises error once', async (t) => {
    const w = new DeadWorker();
    const rpc = new RpcPeer<Record<string, never>, M, Record<string, never>, E>(w, {});
    watchWorker(w, rpc);
    const errors: unknown[] = [];
    rpc.on('error', (e) => errors.push(e));
    const pending = rpc.call('work', null);
    w.fire(t);
    w.fire(t);
    await expect(pending).rejects.toMatchObject({ code: 'unexpected' });
    expect(errors).toEqual([{ kind: 'other', code: 'unexpected' }]);
  });

  it('calls after the worker died reject at once without posting', async () => {
    const w = new DeadWorker();
    const rpc = new RpcPeer<Record<string, never>, M, Record<string, never>, E>(w, {});
    watchWorker(w, rpc);
    w.fire('error');
    const before = w.posted;
    await expect(rpc.call('work', null)).rejects.toMatchObject({ code: 'unexpected' });
    expect(w.posted).toBe(before);
  });
});
