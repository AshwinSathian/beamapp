import { HandshakeError, ProtocolError, SinkError } from '../engine/errors';

// The ErrorCode catalog (docs/design/copy.md, error table). Every failed flow state carries exactly one of these;
// the UI renders the matching ErrorPanel. Raw error messages never reach the screen.
export const ERROR_CODES = [
  'link_invalid',
  'slot_not_found',
  'slot_expired',
  'already_claimed',
  'sender_declined',
  'confirm_failed',
  'proto_mismatch',
  'host_offline',
  'connect_failed',
  'connect_failed_relay_off',
  'webrtc_unavailable',
  'in_app_browser',
  'too_large_for_browser',
  'disk_full',
  'permission_denied',
  'folder_blocked',
  'peer_left',
  'cancelled_by_peer',
  'file_changed',
  'file_unreadable',
  'write_failed',
  'rate_limited',
  'unexpected',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const RATE_LIMIT_WAIT_S = 60; // copy.md 7 rate_limited: Try again enabled after 60 s

export function isErrorCode(x: unknown): x is ErrorCode {
  return typeof x === 'string' && (ERROR_CODES as readonly string[]).includes(x);
}

/** An error that already carries a catalog code (api.ts, signalling.ts and peer.ts throw these). */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'AppError';
  }
}

/**
 * Maps anything thrown inside a flow to one catalog code.
 * - AppError(code)                                → code
 * - HandshakeError(any)                           → confirm_failed
 * - ProtocolError('declined' | 'cancelled')       → cancelled_by_peer
 * - ProtocolError(any other)                      → unexpected
 * - SinkError('disk_full')                        → disk_full
 * - SinkError('permission')                       → permission_denied
 * - SinkError('folder_blocked')                   → folder_blocked
 * - SinkError('too_large_for_browser')            → too_large_for_browser
 * - SinkError(any other, incl. bad_path, path_too_long, cancelled) → write_failed
 * - anything else                                 → unexpected
 */
export function toErrorCode(e: unknown): ErrorCode {
  if (e instanceof AppError) return e.code;
  if (e instanceof HandshakeError) return 'confirm_failed';
  if (e instanceof ProtocolError) {
    // Engine-only codes (unexpected_ctrl, bad_state, premature_done, bad_message...) have no copy: Q44.
    return e.code === 'declined' || e.code === 'cancelled' ? 'cancelled_by_peer' : 'unexpected';
  }
  if (e instanceof SinkError) {
    switch (e.code) {
      case 'disk_full':
        return 'disk_full';
      case 'permission':
        return 'permission_denied';
      case 'folder_blocked':
        return 'folder_blocked';
      case 'too_large_for_browser':
        return 'too_large_for_browser';
      default:
        return 'write_failed'; // incl. path_too_long (Q25)
    }
  }
  return 'unexpected';
}
