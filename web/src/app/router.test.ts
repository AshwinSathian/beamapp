// Contract tests for router.ts (APP-ROUTER). Rules: router.ts header and frontend.md 2.
import { describe, expect, it } from 'vitest';
import {
  Router,
  parseRoute,
  readInitialRoute,
  receiveUrl,
  restoreLink,
  type HistoryLike,
  type Route,
} from './router';

const SLOT = 'AbCdEfGhIjKlMnOpQrSt_-'; // 22 base64url chars
const K16 = 'AAECAwQFBgcICQoLDA0ODw'; // b64u of bytes 0..15

describe('parseRoute', () => {
  it.each<[string, string, Route]>([
    ['/', '', { name: 'home' }],
    // ADR-0013: owner pages and invite links are gone
    ['/login', '', { name: 'notFound' }],
    ['/invites', '', { name: 'notFound' }],
    [`/i/${SLOT}`, '', { name: 'notFound' }],
    [`/r/${SLOT}/`, '', { name: 'receive', slotId: SLOT, kLink: null }],
    ['/r/short', `#${K16}`, { name: 'notFound' }],
    [`/r/${SLOT}/extra`, '', { name: 'notFound' }],
    ['/nope', '', { name: 'notFound' }],
    ['/r/', '', { name: 'notFound' }],
  ])('%s %s', (path, hash, want) => expect(parseRoute(path, hash)).toEqual(want));

  it('receive with a valid 16-byte fragment', () => {
    const r = parseRoute(`/r/${SLOT}`, `#${K16}`);
    expect(r.name).toBe('receive');
    if (r.name !== 'receive') return;
    expect(r.slotId).toBe(SLOT);
    expect(Array.from(r.kLink ?? [])).toEqual(Array.from({ length: 16 }, (_, i) => i));
  });

  it.each(['', '#', '#AAECAwQFBgcICQoLDA0O', `#${K16}AA`, '#!!!!', `#${K16}==`])(
    'receive with a bad fragment %j -> kLink null',
    (hash) => {
      const r = parseRoute(`/r/${SLOT}`, hash);
      expect(r).toEqual({ name: 'receive', slotId: SLOT, kLink: null });
    },
  );
});

class FakeHistory implements HistoryLike {
  calls: [string, string][] = [];
  replaceState(_d: unknown, _u: string, url: string) {
    this.calls.push(['replace', url]);
  }
  pushState(_d: unknown, _u: string, url: string) {
    this.calls.push(['push', url]);
  }
}

describe('readInitialRoute', () => {
  it('strips the fragment with replaceState(null, "", pathname) and still returns the key', () => {
    const h = new FakeHistory();
    const r = readInitialRoute({ pathname: `/r/${SLOT}`, hash: `#${K16}` }, h);
    expect(h.calls).toEqual([['replace', `/r/${SLOT}`]]);
    expect(r.name === 'receive' && r.kLink?.length).toBe(16);
  });
  it('no hash: history untouched', () => {
    const h = new FakeHistory();
    readInitialRoute({ pathname: '/', hash: '' }, h);
    expect(h.calls).toEqual([]);
  });
  it('a hash on any route is stripped too', () => {
    const h = new FakeHistory();
    readInitialRoute({ pathname: '/login', hash: '#x' }, h);
    expect(h.calls).toEqual([['replace', '/login']]);
  });
});

describe('Router', () => {
  function setup(pathname = '/', hash = '') {
    const loc = { pathname, hash };
    const h = new FakeHistory();
    let pop: () => void = () => undefined;
    const r = new Router({ location: loc, history: h, onPopState: (cb) => (pop = cb) });
    return { r, loc, h, pop: () => pop() };
  }

  it('current starts from the initial location, fragment stripped', () => {
    const { r, h } = setup(`/r/${SLOT}`, `#${K16}`);
    expect(r.current.name).toBe('receive');
    expect(h.calls).toEqual([['replace', `/r/${SLOT}`]]);
  });

  it('navigate pushes and notifies', () => {
    const { r, h } = setup('/');
    const seen: string[] = [];
    r.onChange((x) => seen.push(x.name));
    r.navigate('/nope');
    expect(h.calls.at(-1)).toEqual(['push', '/nope']);
    expect(r.current).toEqual({ name: 'notFound' });
    expect(seen).toEqual(['notFound']);
  });

  it('popstate re-reads the location and ignores any hash', () => {
    const { r, loc, pop } = setup('/');
    const seen: Route[] = [];
    r.onChange((x) => seen.push(x));
    loc.pathname = `/r/${SLOT}`;
    loc.hash = `#${K16}`;
    pop();
    expect(seen).toEqual([{ name: 'receive', slotId: SLOT, kLink: null }]);
  });
});

describe('restoring the link when this browser cannot receive', () => {
  const key = Uint8Array.from({ length: 16 }, (_, i) => i);
  it('receiveUrl builds origin + /r/<id># + b64u(key)', () => {
    expect(receiveUrl('https://beam.example', SLOT, key)).toBe(`https://beam.example/r/${SLOT}#${K16}`);
  });
  it('restoreLink puts the fragment back with replaceState (no push)', () => {
    const h = new FakeHistory();
    restoreLink(h, SLOT, key);
    expect(h.calls).toEqual([['replace', `/r/${SLOT}#${K16}`]]);
  });
  it('round trip: a restored URL parses back to the same key', () => {
    const r = parseRoute(`/r/${SLOT}`, `#${K16}`);
    expect(r.name === 'receive' && Array.from(r.kLink ?? [])).toEqual(Array.from(key));
  });
});
