// Typed fetch wrappers for server.md sections 2 and 6. No retries. Every failure becomes an AppError carrying a
// catalog code (docs/design/copy.md), via mapApiError. Requests are same-origin with JSON bodies. Nothing needs
// a credential: anyone may create a slot (ADR-0013); slot tokens travel in the body.
//
// Status -> ErrorCode, per route (server error code in parentheses where the server sends one):
//   any route   network failure (fetch rejects), 502, 503 (except where listed), 504, 520-530 -> host_offline
//               400 (bad_request), 403 (bad_origin), 404 (not_found), 405, 413 (too_large), other 4xx, 500, 501 -> unexpected
//               401 -> unexpected; 429 -> rate_limited (except turn, below)
//   createSlot  503 (capacity) -> rate_limited
//   claim       404 (slot_not_found) -> slot_not_found; 409 (already_claimed) -> already_claimed;
//               410 (slot_expired) -> slot_expired
//   turn        403 (bad_token), 409 (not_paired) -> unexpected; 503 (relay_disabled) -> connect_failed_relay_off;
//               429 (slot_cap, or rate_limited from the per-minute or per-day relay limit) -> connect_failed_relay_off:
//               the client cannot tell the per-day limit from the others, and for it "wait a minute" is not true
import { AppError, type ErrorCode } from '../flows/errors';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface IceServerJson {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export type ApiRoute = 'createSlot' | 'claim' | 'turn';

export interface Api {
  createSlot(): Promise<{ slotId: string; senderToken: string; expiresAt: string }>;
  claim(slotId: string): Promise<{ receiverToken: string }>;
  turn(o: {
    slotId: string;
    role: 's' | 'r';
    token: string;
  }): Promise<{ iceServers: IceServerJson[]; ttl: number }>;
}

/** `origin` defaults to '' (relative URLs, same origin). Paths: server.md section 2. */
export function createApi(o: { fetch: FetchLike; origin?: string }): Api {
  const origin = o.origin ?? '';
  async function call(route: ApiRoute, method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res: Response;
    try {
      res = await o.fetch(origin + path, {
        method,
        headers,
        mode: 'same-origin',
        // Firefox sends `Origin: null` on same-origin POSTs under the page's `Referrer-Policy: no-referrer`, which
        // the server's exact Origin check refuses (Q59). strict-origin keeps Origin real and cuts Referer to the
        // origin, so a slot id in the page path never reaches edge logs (Q60).
        referrerPolicy: 'strict-origin',
        redirect: 'error', // a redirect (e.g. an Access login page) is a host problem, not data
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new AppError(mapApiError(route, 0, undefined));
    }
    if (!res.ok) throw await fail(route, res);
    return res;
  }
  async function fail(route: ApiRoute, res: Response): Promise<AppError> {
    let code: string | undefined;
    try {
      const j = (await res.json()) as { error?: unknown };
      if (typeof j.error === 'string') code = j.error;
    } catch {
      // non-JSON error body (proxy page): status alone decides
    }
    return new AppError(mapApiError(route, res.status, code));
  }
  const json = async <T>(r: Response): Promise<T> => {
    try {
      return (await r.json()) as T;
    } catch {
      throw new AppError('unexpected');
    }
  };

  return {
    async createSlot() {
      return json(await call('createSlot', 'POST', '/api/slots'));
    },
    async claim(slotId) {
      return json(await call('claim', 'POST', `/api/slots/${encodeURIComponent(slotId)}/claim`));
    },
    async turn(t) {
      return json(await call('turn', 'POST', '/api/turn', t));
    },
  };
}

/**
 * The table above as a function. `status` 0 means the request never got a response (network failure).
 */
export function mapApiError(route: ApiRoute, status: number, serverCode: string | undefined): ErrorCode {
  const c = serverCode;
  if (status === 429) return route === 'turn' ? 'connect_failed_relay_off' : 'rate_limited';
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
  if (route === 'claim') {
    if (status === 404 && c === 'slot_not_found') return 'slot_not_found';
    if (status === 409 && c === 'already_claimed') return 'already_claimed';
    if (status === 410 && c === 'slot_expired') return 'slot_expired';
  }
  return 'unexpected';
}
