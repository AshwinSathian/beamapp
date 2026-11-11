import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppError } from './errors';
import type { Api } from '../net/api';

beforeAll(() => {
  (globalThis as unknown as { $state: <T>(x: T) => T }).$state = (x) => x;
});
afterEach(() => vi.useRealTimers());

const api = (o: Partial<Api>) => o as Api;

describe('OwnerFlow', () => {
  it('check maps the session answer; a host failure is fatal and leaves a visitor', async () => {
    const { OwnerFlow } = await import('./owner.svelte');
    const a = new OwnerFlow(api({ session: async () => true }));
    await a.check();
    expect(a.session).toBe('owner');
    const b = new OwnerFlow(
      api({
        session: async () => {
          throw new AppError('host_offline');
        },
      }),
    );
    await b.check();
    expect([b.session, b.fatal]).toEqual(['visitor', 'host_offline']);
  });

  it('wrong passphrase is inline; rate_limited counts down 60 s and blocks submits meanwhile', async () => {
    vi.useFakeTimers();
    const { OwnerFlow, RATE_LIMIT_WAIT_S } = await import('./owner.svelte');
    let code: 'login_failed' | 'rate_limited' | null = 'login_failed';
    const login = vi.fn(async () => {
      if (code) throw new AppError(code);
    });
    const f = new OwnerFlow(api({ login }));
    expect(await f.signIn('x')).toBe(false);
    expect(f.loginError).toBe('login_failed');
    code = 'rate_limited';
    await f.signIn('x');
    expect([f.loginError, f.waitLeft]).toEqual(['rate_limited', RATE_LIMIT_WAIT_S]);
    code = null;
    expect(await f.signIn('x')).toBe(false);
    expect(login).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(RATE_LIMIT_WAIT_S * 1000);
    expect([f.waitLeft, f.loginError]).toEqual([0, undefined]);
    expect(await f.signIn('x')).toBe(true);
    expect(f.session).toBe('owner');
  });

  it('sign out treats 401 as signed out and shows other failures', async () => {
    const { OwnerFlow } = await import('./owner.svelte');
    const f = new OwnerFlow(
      api({
        logout: async () => {
          throw new AppError('session_expired');
        },
      }),
    );
    await f.signOut();
    expect(f.session).toBe('visitor');
    const g = new OwnerFlow(
      api({
        logout: async () => {
          throw new AppError('host_offline');
        },
      }),
    );
    await g.signOut();
    expect(g.fatal).toBe('host_offline');
  });
});
