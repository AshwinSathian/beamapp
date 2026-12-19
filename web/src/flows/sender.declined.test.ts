// FIX-DECLINE-COPY (audit U2, copy.md 7 cancelled_by_peer): a receiver that declines the offer must not leave
// the sender reading "Finished files are saved on the receiving device".
import { beforeAll, describe, expect, it } from 'vitest';
import type { SenderEvent } from './sender';
import { PEER_DECLINED, errorCopy } from '../ui/errors';

beforeAll(() => {
  (globalThis as unknown as { $state: <T>(x: T) => T }).$state = (x) => x;
});

const slot = { slotId: 'S'.repeat(22), senderToken: 'T'.repeat(22), link: 'https://x/r/S#k', expiresAt: 1 };

async function flowAt(upTo: 'connecting' | 'offering' | 'sending') {
  const { SenderFlow } = await import('./sender.svelte');
  const f = new SenderFlow({ run: () => undefined });
  const steps: SenderEvent[] = [
    { type: 'pick', items: [{ path: 'a', kind: 'file', size: 1 }] },
    { type: 'share' },
    { type: 'slotCreated', ...slot },
    { type: 'peerJoined' },
    { type: 'peerInfo', label: 'L', sas: ['a', 'b', 'c', 'd', 'e'] },
    { type: 'allow' },
  ];
  if (upTo !== 'connecting') steps.push({ type: 'connected', path: 'direct' });
  if (upTo === 'sending') steps.push({ type: 'accepted' });
  for (const e of steps) f.dispatch(e);
  expect(f.state.phase).toBe(upTo);
  return f;
}

describe('SenderFlow.failedFrom', () => {
  it('records the phase a failure came from: a cancel while offering is a decline', async () => {
    const f = await flowAt('offering');
    expect(f.failedFrom).toBeNull();
    f.dispatch({ type: 'error', code: 'cancelled_by_peer' });
    expect(f.state.phase).toBe('failed');
    expect(f.failedFrom).toBe('offering');
  });

  it('a cancel while sending is not a decline', async () => {
    const f = await flowAt('sending');
    f.dispatch({ type: 'peerCancelled' });
    expect(f.failedFrom).toBe('sending');
  });

  it('clears on reset', async () => {
    const f = await flowAt('connecting');
    f.dispatch({ type: 'peerLeft' });
    expect(f.failedFrom).toBe('connecting');
    f.dispatch({ type: 'reset' });
    expect(f.failedFrom).toBeNull();
  });
});

describe('decline copy', () => {
  it('replaces title and body only; the Send again action stays', () => {
    const base = errorCopy('cancelled_by_peer', 's');
    const c = { ...base, ...PEER_DECLINED };
    expect(c.title).toBe('They declined');
    expect(c.body).toBe('Nothing was sent.');
    expect(c.primary).toEqual(base.primary);
    expect(base.body).toContain('Finished files are saved');
  });
});
