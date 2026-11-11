import { describe, expect, it } from 'vitest';
import { Router } from './router';

describe('Router.replace', () => {
  it('replaceStates the path, notifies, never pushes', () => {
    const calls: string[] = [];
    const history = {
      pushState: (_d: unknown, _u: string, url: string) => calls.push(`push ${url}`),
      replaceState: (_d: unknown, _u: string, url: string) => calls.push(`replace ${url}`),
    };
    const r = new Router({
      location: { pathname: '/login', hash: '' },
      history,
      onPopState: () => undefined,
    });
    const seen: string[] = [];
    r.onChange((x) => seen.push(x.name));
    r.replace('/');
    expect(calls).toEqual(['replace /']);
    expect(seen).toEqual(['home']);
    expect(r.current).toEqual({ name: 'home' });
  });
});
