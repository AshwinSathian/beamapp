// Queue semantics of the receiver wrapper, run without the Svelte compiler by stubbing the $state rune.
import { beforeAll, describe, expect, it } from 'vitest';
import { initialReceiverState, type ReceiverEffect, type ReceiverEvent } from './receiver';

beforeAll(() => {
  (globalThis as unknown as { $state: <T>(x: T) => T }).$state = (x) => x;
});

async function make(run: (fx: ReceiverEffect, d: (e: ReceiverEvent) => void) => unknown) {
  const { ReceiverFlow } = await import('./receiver.svelte');
  return new ReceiverFlow(
    initialReceiverState({ slotId: 'S'.repeat(22), linkValid: true, inAppBrowser: false }),
    {
      run,
    },
  );
}

describe('ReceiverFlow dispatch queue', () => {
  it('finishes the old step effects before a nested event, and the outer call drains synchronously', async () => {
    const log: string[] = [];
    const f = await make((fx, dispatch) => {
      log.push(`${fx.type}@${f.state.phase}`);
      if (fx.type === 'cancelTransfer') dispatch({ type: 'error', code: 'unexpected' });
    });
    const d = f.dispatch; // unbound use must work
    d({ type: 'receive' });
    d({ type: 'claimed', receiverToken: 'T'.repeat(22) });
    d({ type: 'peerInfo', label: 'L', sas: ['a', 'b', 'c', 'd', 'e'] });
    d({ type: 'allowed' });
    log.length = 0;
    d({ type: 'cancel' });
    expect(log).toEqual(['cancelTransfer@cancelled', 'bye@cancelled']);
    expect(f.state.phase).toBe('cancelled');
    expect(f.state.receiverToken).toBeNull();
  });

  it('runs pickDestination before dispatch(save) returns', async () => {
    let picked = false;
    const f = await make((fx) => {
      if (fx.type === 'pickDestination') picked = true;
    });
    const d = f.dispatch;
    d({ type: 'receive' });
    d({ type: 'claimed', receiverToken: 'T'.repeat(22) });
    d({ type: 'peerInfo', label: 'L', sas: ['a', 'b', 'c', 'd', 'e'] });
    d({ type: 'allowed' });
    const sink = { kind: 'blob' } as never;
    d({ type: 'manifest', summary: { fileCount: 1, dirCount: 0, totalBytes: 1, maxFileBytes: 1, sink } });
    expect(f.state.phase).toBe('reviewing');
    d({ type: 'save', verify: false });
    expect(picked).toBe(true);
  });

  it('a rejected promise from an effect becomes an error event', async () => {
    const f = await make((fx) => (fx.type === 'claim' ? Promise.reject(new Error('x')) : undefined));
    f.dispatch({ type: 'receive' });
    await Promise.resolve();
    await Promise.resolve();
    expect(f.state.phase).toBe('failed');
  });

  it('runs restoreLink at mount for in_app_browser, not for link_invalid', async () => {
    const { ReceiverFlow } = await import('./receiver.svelte');
    const ran = (o: { linkValid: boolean; inAppBrowser: boolean }) => {
      const log: string[] = [];
      new ReceiverFlow(initialReceiverState({ slotId: 'S'.repeat(22), ...o }), {
        run: (fx) => void log.push(fx.type),
      });
      return log;
    };
    expect(ran({ linkValid: true, inAppBrowser: true })).toEqual(['restoreLink']);
    expect(ran({ linkValid: false, inAppBrowser: false })).toEqual([]);
  });

  it('a throwing effect does not skip later effects', async () => {
    const log: string[] = [];
    const f = await make((fx) => {
      log.push(fx.type);
      if (fx.type === 'claim') throw new Error('boom');
    });
    f.dispatch({ type: 'receive' });
    expect(f.state.phase).toBe('failed');
    expect(log).toEqual(['claim']);
  });
});
