// Contract tests for toErrorCode (FLOW-SENDER). Mapping table: header of errors.ts.
import { describe, expect, it } from 'vitest';
import { AppError, ERROR_CODES, isErrorCode, toErrorCode } from './errors';
import { HandshakeError, ProtocolError, SinkError } from '../engine/errors';

describe('ERROR_CODES', () => {
  it('matches the copy.md catalog exactly, in order', () => {
    expect(ERROR_CODES).toEqual([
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
      'login_failed',
      'session_expired',
      'unexpected',
    ]);
  });
  it('isErrorCode', () => {
    expect(isErrorCode('disk_full')).toBe(true);
    expect(isErrorCode('nope')).toBe(false);
    expect(isErrorCode(3)).toBe(false);
  });
});

describe('toErrorCode', () => {
  it.each<[unknown, string]>([
    [new AppError('slot_expired'), 'slot_expired'],
    [new AppError('host_offline'), 'host_offline'],
    [new HandshakeError('confirm_failed'), 'confirm_failed'],
    [new HandshakeError('bad_public_key'), 'confirm_failed'],
    [new ProtocolError('declined'), 'cancelled_by_peer'],
    [new ProtocolError('cancelled'), 'cancelled_by_peer'],
    [new ProtocolError('auth_failed'), 'unexpected'],
    [new ProtocolError('gap'), 'unexpected'],
    [new SinkError('disk_full'), 'disk_full'],
    [new SinkError('permission'), 'permission_denied'],
    [new SinkError('folder_blocked'), 'folder_blocked'],
    [new SinkError('too_large_for_browser'), 'too_large_for_browser'],
    [new SinkError('bad_path'), 'write_failed'],
    [new SinkError('path_too_long'), 'write_failed'],
    [new SinkError('cancelled'), 'write_failed'],
    [new Error('boom'), 'unexpected'],
    ['string', 'unexpected'],
    [undefined, 'unexpected'],
  ])('%s -> %s', (e, code) => {
    expect(toErrorCode(e)).toBe(code);
  });
});
