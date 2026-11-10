// Queue semantics of the receiver wrapper, run without the Svelte compiler by stubbing the $state rune.
import { beforeAll, describe, expect, it } from 'vitest';
import { initialReceiverState, type ReceiverEffect, type ReceiverEvent } from './receiver';

beforeAll(() => {
  (globalThis as unknown as { $state: <T>(x: T) => T }).$state = (x) => x;
});

async function make(run: (fx: ReceiverEffect, d: (e: ReceiverEvent) => void) => void) {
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
      if (fx.type === 'claim') dispatch({ type: 'error', code: 'slot_expired' });
    });
    const d = f.dispatch; // unbound use must work
    d({ type: 'receive' });
    expect(log).toEqual(['claim@claiming']);
    expect(f.state.phase).toBe('failed');
    expect(f.state.receiverToken).toBeNull();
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
