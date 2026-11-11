import { b64uDecode, b64uEncode } from '../engine/bytes';

// Tiny history router (frontend.md 2). No hash routing: the hash carries K_link.
//
// parseRoute(pathname, hash), pure:
//   '/'                      -> home
//   '/login'                 -> login
//   '/invites'               -> invites
//   '/r/<slotId>'            -> receive; slotId must be 22 base64url chars, else notFound.
//                               kLink = b64uDecode(hash without '#') when it decodes to exactly 16 bytes, else null
//                               (the receive screen then shows link_invalid).
//   '/i/<inviteToken>'       -> guest; token must be 22 base64url chars, else notFound
//   one trailing '/' is ignored ('/login/' == '/login'); anything else -> notFound
//
// readInitialRoute(location, history): parses, and if location.hash is non-empty calls
//   history.replaceState(null, '', location.pathname) BEFORE returning, so the fragment leaves the URL bar and
//   history before any network call. Called once at startup.
// receiveUrl(origin, slotId, kLink): `${origin}/r/${slotId}#${b64uEncode(kLink)}`, built from memory for Copy link.
// restoreLink(history, slotId, kLink): history.replaceState(null, '', `/r/${slotId}#${b64uEncode(kLink)}`). Used ONLY
//   when the receiver stops before any network call because the browser cannot receive here (receiver flow
//   effect `restoreLink`: failed(in_app_browser) or failed(webrtc_unavailable)), so "Open in browser" carries the
//   key. Nothing was claimed, so the link is still unused.
// Router: holds `current`, updates on popstate (hash is ignored there: a K_link is only read at startup) and on
//   navigate(path) (pushState then notify). onChange listeners are called after every change.
export type Route =
  | { name: 'home' }
  | { name: 'login' }
  | { name: 'invites' }
  | { name: 'receive'; slotId: string; kLink: Uint8Array | null }
  | { name: 'guest'; inviteToken: string }
  | { name: 'notFound' };

export interface LocationLike {
  readonly pathname: string;
  readonly hash: string;
}
export interface HistoryLike {
  replaceState(data: unknown, unused: string, url: string): void;
  pushState(data: unknown, unused: string, url: string): void;
}

const ID = /^[A-Za-z0-9_-]{22}$/;
const STATIC: Record<string, Route> = {
  '/': { name: 'home' },
  '/login': { name: 'login' },
  '/invites': { name: 'invites' },
};

function kLinkOf(hash: string): Uint8Array | null {
  try {
    const k = b64uDecode(hash.startsWith('#') ? hash.slice(1) : hash);
    return k.length === 16 ? k : null;
  } catch {
    return null;
  }
}

export function parseRoute(pathname: string, hash: string): Route {
  const p = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const fixed = STATIC[p];
  if (fixed) return fixed;
  const m = /^\/([ri])\/([^/]*)$/.exec(p);
  const id = m?.[2] ?? '';
  if (!m || !ID.test(id)) return { name: 'notFound' };
  return m[1] === 'r'
    ? { name: 'receive', slotId: id, kLink: kLinkOf(hash) }
    : { name: 'guest', inviteToken: id };
}

export function readInitialRoute(location: LocationLike, history: HistoryLike): Route {
  const route = parseRoute(location.pathname, location.hash);
  // Strip before returning (and so before any network call): the fragment is key material (security.md).
  if (location.hash !== '') history.replaceState(null, '', location.pathname);
  return route;
}

export function receiveUrl(origin: string, slotId: string, kLink: Uint8Array): string {
  return `${origin}/r/${slotId}#${b64uEncode(kLink)}`;
}

export function restoreLink(history: HistoryLike, slotId: string, kLink: Uint8Array): void {
  history.replaceState(null, '', `/r/${slotId}#${b64uEncode(kLink)}`);
}

export class Router {
  #current: Route;
  #listeners: ((r: Route) => void)[] = [];
  #location: LocationLike;
  #history: HistoryLike;

  constructor(o: { location: LocationLike; history: HistoryLike; onPopState: (cb: () => void) => void }) {
    this.#location = o.location;
    this.#history = o.history;
    this.#current = readInitialRoute(o.location, o.history);
    // Hash ignored here: a K_link is only read at startup.
    o.onPopState(() => {
      this.#set(parseRoute(this.#location.pathname, ''));
    });
  }
  get current(): Route {
    return this.#current;
  }
  navigate(path: string): void {
    this.#history.pushState(null, '', path);
    this.#set(parseRoute(path, ''));
  }
  // Redirects: replaces the current entry so Back does not return to the page that redirected. Path only (no fragment).
  replace(path: string): void {
    this.#history.replaceState(null, '', path);
    this.#set(parseRoute(path, ''));
  }
  onChange(cb: (r: Route) => void): void {
    this.#listeners.push(cb);
  }
  #set(r: Route): void {
    this.#current = r;
    for (const cb of this.#listeners) cb(r);
  }
}
