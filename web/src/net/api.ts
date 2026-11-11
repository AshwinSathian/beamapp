// Typed fetch wrappers for server.md sections 2 and 6. No retries. Every failure becomes an AppError carrying a
// catalog code (docs/design/copy.md), via mapApiError. Requests are same-origin with credentials, JSON bodies,
// and `Authorization: Invite <token>` only for guest slot creation.
//
// Status -> ErrorCode, per route (server error code in parentheses where the server sends one):
//   any route   network failure (fetch rejects), 502, 503 (except where listed), 504, 520-530 -> host_offline
//               400 (bad_request), 403 (bad_origin), 404 (not_found), 405, 413 (too_large), other 4xx, 500, 501 -> unexpected
//               429 -> rate_limited (except turn slot_cap, below)
//   login       401 (bad_credentials) -> login_failed
//   logout      401 -> session_expired
//   session     200 -> true; 401 (no_session) -> false (not an error)
//   createSlot  401 without an invite -> session_expired; 401 (unauthorized) with an invite -> link_invalid;
//               403 (invite_used) -> already_claimed; 403 (invite_expired) -> slot_expired;
//               503 (capacity) -> rate_limited
//   claim       404 (slot_not_found) -> slot_not_found; 409 (already_claimed) -> already_claimed;
//               410 (slot_expired) -> slot_expired
//   turn        403 (bad_token), 409 (not_paired) -> unexpected; 503 (relay_disabled) -> connect_failed_relay_off;
//               429 (slot_cap) -> connect_failed_relay_off (429 with any other code stays rate_limited)
//   invites     401 -> session_expired; 404 -> unexpected
import { AppError, type ErrorCode } from '../flows/errors';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface IceServerJson {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface InviteInfo {
  inviteId: string;
  label: string;
  expiresAt: string;
  used: boolean;
}

export type ApiRoute =
  | 'login'
  | 'logout'
  | 'session'
  | 'createSlot'
  | 'claim'
  | 'turn'
  | 'createInvite'
  | 'listInvites'
  | 'revokeInvite';

export interface Api {
  login(passphrase: string): Promise<void>;
  logout(): Promise<void>;
  /** true for an owner session, false for 401 no_session. */
  session(): Promise<boolean>;
  createSlot(o?: { invite?: string }): Promise<{ slotId: string; senderToken: string; expiresAt: string }>;
  claim(slotId: string): Promise<{ receiverToken: string }>;
  turn(o: {
    slotId: string;
    role: 's' | 'r';
    token: string;
  }): Promise<{ iceServers: IceServerJson[]; ttl: number }>;
  createInvite(label?: string): Promise<{ inviteId: string; token: string; expiresAt: string }>;
  listInvites(): Promise<InviteInfo[]>;
  revokeInvite(id: string): Promise<void>;
}

/** `origin` defaults to '' (relative URLs, same origin). Paths: server.md section 2. */
export function createApi(o: { fetch: FetchLike; origin?: string }): Api {
  const origin = o.origin ?? '';
  async function call(
    route: ApiRoute,
    method: string,
    path: string,
    body?: unknown,
    invite?: string,
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (invite) headers.authorization = `Invite ${invite}`;
    let res: Response;
    try {
      res = await o.fetch(origin + path, {
        method,
        headers,
        credentials: 'same-origin',
        mode: 'same-origin',
        // Firefox sends `Origin: null` on same-origin POSTs under the page's `Referrer-Policy: no-referrer`, which
        // the server's exact Origin check refuses (Q59). strict-origin keeps Origin real and cuts Referer to the
        // origin, so an invite token or slot id in the page path never reaches edge logs (Q60).
        referrerPolicy: 'strict-origin',
        redirect: 'error', // a redirect (e.g. an Access login page) is a host problem, not data
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new AppError(mapApiError(route, 0, undefined));
    }
    if (!res.ok) throw await fail(route, res, !!invite);
    return res;
  }
  async function fail(route: ApiRoute, res: Response, hasInvite: boolean): Promise<AppError> {
    let code: string | undefined;
    try {
      const j = (await res.json()) as { error?: unknown };
      if (typeof j.error === 'string') code = j.error;
    } catch {
      // non-JSON error body (proxy page): status alone decides
    }
    return new AppError(mapApiError(route, res.status, code, hasInvite));
  }
  const json = async <T>(r: Response): Promise<T> => {
    try {
      return (await r.json()) as T;
    } catch {
      throw new AppError('unexpected');
    }
  };

  return {
    async login(passphrase) {
      await call('login', 'POST', '/api/login', { passphrase });
    },
    async logout() {
      await call('logout', 'POST', '/api/logout');
    },
    async session() {
      try {
        await call('session', 'GET', '/api/session');
        return true;
      } catch (e) {
        // 401 no_session is the normal signed-out answer, not an error (header table)
        if (e instanceof AppError && e.code === 'session_expired') return false;
        throw e;
      }
    },
    async createSlot(opt) {
      return json(await call('createSlot', 'POST', '/api/slots', undefined, opt?.invite));
    },
    async claim(slotId) {
      return json(await call('claim', 'POST', `/api/slots/${encodeURIComponent(slotId)}/claim`));
    },
    async turn(t) {
      return json(await call('turn', 'POST', '/api/turn', t));
    },
    async createInvite(label) {
      return json(await call('createInvite', 'POST', '/api/invites', { label }));
    },
    async listInvites() {
      return json(await call('listInvites', 'GET', '/api/invites'));
    },
    async revokeInvite(id) {
      await call('revokeInvite', 'DELETE', `/api/invites/${encodeURIComponent(id)}`);
    },
  };
}

/**
 * The table above as a function. `status` 0 means the request never got a response (network failure).
 * `hasInvite` only matters for createSlot 401.
 */
export function mapApiError(
  route: ApiRoute,
  status: number,
  serverCode: string | undefined,
  hasInvite = false,
): ErrorCode {
  const c = serverCode;
  if (status === 429)
    return route === 'turn' && c === 'slot_cap' ? 'connect_failed_relay_off' : 'rate_limited';
  if (status === 503) {
    if (route === 'turn' && c === 'relay_disabled') return 'connect_failed_relay_off';
    if (route === 'createSlot' && c === 'capacity') return 'rate_limited';
  }
  if (
    status === 0 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    (status >= 520 && status <= 530)
  ) {
    return 'host_offline';
  }
  if (status === 401) {
    if (route === 'login') return 'login_failed';
    if (route === 'createSlot' && hasInvite) return 'link_invalid';
    if (route === 'session') return 'session_expired';
    if (route === 'claim' || route === 'turn') return 'unexpected';
    return 'session_expired';
  }
  if (route === 'createSlot' && status === 403) {
    if (c === 'invite_used') return 'already_claimed';
    if (c === 'invite_expired') return 'slot_expired';
  }
  if (route === 'claim') {
    if (status === 404 && c === 'slot_not_found') return 'slot_not_found';
    if (status === 409 && c === 'already_claimed') return 'already_claimed';
    if (status === 410 && c === 'slot_expired') return 'slot_expired';
  }
  return 'unexpected';
}
