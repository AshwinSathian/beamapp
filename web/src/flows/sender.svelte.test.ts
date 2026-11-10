// Queue semantics of the runes wrappers, run without the Svelte compiler by stubbing the $state rune.
import { beforeAll, describe, expect, it } from 'vitest';
import type { SenderEffect, SenderEvent } from './sender';

beforeAll(() => {
  (globalThis as unknown as { $state: <T>(x: T) => T }).$state = (x) => x;
});

const slot = { slotId: 'S'.repeat(22), senderToken: 'T'.repeat(22), link: 'https://x/r/S#k', expiresAt: 1 };

async function toAllowPrompt(run: (fx: SenderEffect, d: (e: SenderEvent) => void) => void) {
  const { SenderFlow } = await import('./sender.svelte');
  const f = new SenderFlow({ run });
  const d = f.dispatch; // unbound use must work
  d({ type: 'pick', items: [{ path: 'a', kind: 'file', size: 1 }] });
  d({ type: 'share' });
  d({ type: 'slotCreated', ...slot });
  d({ type: 'peerJoined' });
  d({ type: 'peerInfo', label: 'L', sas: ['a', 'b', 'c', 'd', 'e'] });
  return f;
}

describe('SenderFlow dispatch queue', () => {
  it('runs the old step effects before effects of a nested event', async () => {
    const log: string[] = [];
    let armed = false;
    const f = await toAllowPrompt((fx, dispatch) => {
      if (!armed) return;
      log.push(`${fx.type}@${f.state.phase}`);
      if (fx.type === 'sendAllow') dispatch({ type: 'error', code: 'unexpected' });
    });
    armed = true;
    f.dispatch({ type: 'allow' });
    expect(log).toEqual([
      'sendAllow@connecting',
      'startPeer@connecting',
      'cancelTransfer@failed',
      'bye@failed',
    ]);
    expect(f.state.slot).toBeNull();
  });

  it('a throwing effect does not skip later effects and fails the flow', async () => {
    const log: string[] = [];
    let armed = false;
    const f = await toAllowPrompt((fx) => {
      if (!armed) return;
      log.push(fx.type);
      if (fx.type === 'sendAllow') throw new Error('boom');
    });
    armed = true;
    f.dispatch({ type: 'allow' });
    expect(log.slice(0, 2)).toEqual(['sendAllow', 'startPeer']);
    expect(f.state.phase).toBe('failed');
    expect(log).toContain('bye');
  });
});
