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
import type { ErrorCode } from '../flows/errors';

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
  throw new Error('not implemented: NET-API');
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
  throw new Error('not implemented: NET-API');
}
