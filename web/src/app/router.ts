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

export function parseRoute(pathname: string, hash: string): Route {
  throw new Error('not implemented: APP-ROUTER');
}

export function readInitialRoute(location: LocationLike, history: HistoryLike): Route {
  throw new Error('not implemented: APP-ROUTER');
}

export class Router {
  constructor(o: {
    location: LocationLike;
    history: HistoryLike;
    /** Registers the popstate listener (window.addEventListener('popstate', cb) in the app). */
    onPopState: (cb: () => void) => void;
  }) {
    throw new Error('not implemented: APP-ROUTER');
  }
  get current(): Route {
    throw new Error('not implemented: APP-ROUTER');
  }
  navigate(path: string): void {
    throw new Error('not implemented: APP-ROUTER');
  }
  onChange(cb: (r: Route) => void): void {
    throw new Error('not implemented: APP-ROUTER');
  }
}
