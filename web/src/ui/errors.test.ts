import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '../flows/errors';
import { errorCopy, ACTION_LABELS } from './errors';

const VARS = { app: 'Instagram', browser: 'Safari', cap: '4 GB', size: '720 MB', folder: 'Downloads', n: 2 };

describe('error catalog copy', () => {
  for (const code of ERROR_CODES) {
    for (const who of ['s', 'r'] as const) {
      it(`${code} (${who}) has a title, resolved placeholders and valid actions`, () => {
        const c = errorCopy(code, who, VARS);
        expect(c.title.length).toBeGreaterThan(0);
        for (const s of [c.title, c.body, c.detail?.heading, c.detail?.body, c.meta])
          expect(s ?? '').not.toMatch(/[{}]|!|Oops|Uh-oh/);
        for (const a of [c.primary, c.secondary]) if (a) expect(a.label).toBe(ACTION_LABELS[a.id]);
      });
    }
  }

  it('uses the sender and receiver variants', () => {
    expect(errorCopy('cancelled_by_peer', 's').title).toBe('They stopped receiving');
    expect(errorCopy('cancelled_by_peer', 'r').title).toBe('The sender stopped sending');
    expect(errorCopy('confirm_failed', 's').primary?.label).toBe('Start over');
    expect(errorCopy('confirm_failed', 'r').primary).toBeUndefined();
    expect(errorCopy('peer_left', 'r').primary?.label).toBe('Close');
  });
  it('disk_full counts the saved files with plural rules', () => {
    expect(errorCopy('disk_full', 'r', { n: 0 }).body).toMatch(/^Nothing was saved\./);
    expect(errorCopy('disk_full', 'r', { n: 1 }).body).toMatch(/^1 file was saved\./);
    expect(errorCopy('disk_full', 'r', { n: 3 }).body).toMatch(/^3 files were saved\./);
    expect(errorCopy('disk_full', 'r', { size: '720 MB' }).detail?.heading).toBe(
      'About 720 MB more is needed',
    );
  });
  it('only codes with a Detail carry one', () => {
    const withDetail = ERROR_CODES.filter((c) => errorCopy(c, 's', VARS).detail);
    expect(withDetail).toEqual([
      'connect_failed',
      'connect_failed_relay_off',
      'webrtc_unavailable',
      'disk_full',
    ]);
  });
  it('the in-app meta line needs the app name', () => {
    expect(errorCopy('in_app_browser', 'r').meta).toBeUndefined();
    expect(errorCopy('in_app_browser', 'r', { app: 'Instagram' }).meta).toBe(
      'In Instagram, tap the three dots at the top right, then Open in browser.',
    );
  });
});
