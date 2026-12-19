// FIX-COPY-GAPS (Q67 (3), Q68 (3)-(5)): copy that promised an action the screen cannot take.
import { describe, expect, it } from 'vitest';
import { errorCopy } from './errors';
import { peerDeclined } from '../flows/sender';

describe('error copy per side', () => {
  it('connect_failed: no "same link" on either side; the receiver is told to get a new one', () => {
    for (const code of ['connect_failed', 'connect_failed_relay_off'] as const) {
      expect(errorCopy(code, 's').detail?.body).not.toContain('same link');
      expect(errorCopy(code, 'r').detail?.body).toContain('ask the sender for a new link');
    }
    expect(errorCopy('connect_failed', 's').detail?.body).toMatch(/then try again\.$/);
  });

  it('slot_expired on the sender: its own wording and Try again (the files stay selected)', () => {
    const s = errorCopy('slot_expired', 's');
    expect(s.body).not.toContain('Ask them');
    expect(s.body).toContain('try again for a new link');
    expect(s.primary?.id).toBe('tryAgain');
    const r = errorCopy('slot_expired', 'r');
    expect(r.body).toContain('Ask them for a new one');
    expect(r.primary).toBeUndefined();
  });

  it('slot_not_found on the sender (server restart lost the slot): no "Ask them", Try again', () => {
    const s = errorCopy('slot_not_found', 's');
    expect(s.body).not.toContain('Ask them');
    expect(s.primary?.id).toBe('tryAgain');
    expect(errorCopy('slot_not_found', 'r').body).toContain('Ask them for a new one');
  });

  it('too_large_for_browser: the claimed link is not offered again; Close only', () => {
    const c = errorCopy('too_large_for_browser', 'r', { browser: 'Safari', cap: '1 GB', size: '3 GB' });
    expect(c.primary?.id).toBe('close');
    expect(c.secondary).toBeUndefined();
    expect(c.body).toContain('Ask the sender for a new link');
    expect(c.body).not.toContain('Open the link on a computer');
  });
});

describe('peerDeclined', () => {
  it('is any receiver stop before the offer was accepted', () => {
    for (const from of ['handshaking', 'allowPrompt', 'connecting', 'offering'] as const)
      expect(peerDeclined('cancelled_by_peer', from)).toBe(true);
  });
  it('is not a stop once data flowed, nor another error', () => {
    expect(peerDeclined('cancelled_by_peer', 'sending')).toBe(false);
    expect(peerDeclined('cancelled_by_peer', null)).toBe(false);
    expect(peerDeclined('peer_left', 'offering')).toBe(false);
  });
});
