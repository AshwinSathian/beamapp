// Contract tests for api.ts (NET-API). Routes: server.md 2 and 6. Mapping: header of api.ts.
import { describe, expect, it } from 'vitest';
import { createApi, mapApiError, type ApiRoute } from './api';
import { AppError } from '../flows/errors';
import { FakeFetch } from './testing/fakeFetch';

const SLOT = 'S'.repeat(22);

describe('requests', () => {
  it('login posts the passphrase as JSON, same-origin credentials', async () => {
    const f = new FakeFetch().reply({ status: 204 });
    await createApi({ fetch: f.fetch }).login('pw');
    expect(f.requests[0]).toMatchObject({
      url: '/api/login',
      method: 'POST',
      body: JSON.stringify({ passphrase: 'pw' }),
      credentials: 'same-origin',
    });
    expect(f.requests[0]!.headers['content-type']).toBe('application/json');
  });

  it('origin is prefixed when given', async () => {
    const f = new FakeFetch().reply({ status: 200, json: { owner: true } });
    await createApi({ fetch: f.fetch, origin: 'https://beam.example' }).session();
    expect(f.requests[0]!.url).toBe('https://beam.example/api/session');
  });

  it('session: 200 -> true, 401 -> false', async () => {
    const f = new FakeFetch()
      .reply({ status: 200, json: { owner: true } })
      .reply({ status: 401, json: { error: 'no_session' } });
    const api = createApi({ fetch: f.fetch });
    expect(await api.session()).toBe(true);
    expect(await api.session()).toBe(false);
    expect(f.requests[0]!.method).toBe('GET');
  });

  it('createSlot as owner sends no Authorization header', async () => {
    const f = new FakeFetch().reply({
      status: 201,
      json: { slotId: SLOT, senderToken: 'T'.repeat(22), expiresAt: '2026-11-10T12:00:00Z' },
    });
    const r = await createApi({ fetch: f.fetch }).createSlot();
    expect(r.slotId).toBe(SLOT);
    expect(f.requests[0]).toMatchObject({ url: '/api/slots', method: 'POST' });
    expect(f.requests[0]!.headers.authorization).toBeUndefined();
  });

  it('createSlot as a guest sends Authorization: Invite <token>', async () => {
    const f = new FakeFetch().reply({
      status: 201,
      json: { slotId: SLOT, senderToken: 'T'.repeat(22), expiresAt: 'x' },
    });
    await createApi({ fetch: f.fetch }).createSlot({ invite: 'I'.repeat(22) });
    expect(f.requests[0]!.headers.authorization).toBe(`Invite ${'I'.repeat(22)}`);
  });

  it('claim posts to /api/slots/{id}/claim', async () => {
    const f = new FakeFetch().reply({ status: 200, json: { receiverToken: 'R'.repeat(22) } });
    expect(await createApi({ fetch: f.fetch }).claim(SLOT)).toEqual({ receiverToken: 'R'.repeat(22) });
    expect(f.requests[0]).toMatchObject({ url: `/api/slots/${SLOT}/claim`, method: 'POST' });
  });

  it('turn posts slotId, role, token', async () => {
    const f = new FakeFetch().reply({
      status: 200,
      json: { iceServers: [{ urls: ['turn:t:3478'], username: 'u', credential: 'c' }], ttl: 21600 },
    });
    const r = await createApi({ fetch: f.fetch }).turn({ slotId: SLOT, role: 'r', token: 'R'.repeat(22) });
    expect(r.ttl).toBe(21600);
    expect(JSON.parse(f.requests[0]!.body!)).toEqual({ slotId: SLOT, role: 'r', token: 'R'.repeat(22) });
    expect(f.requests[0]!.url).toBe('/api/turn');
  });

  it('invites: create, list, revoke', async () => {
    const f = new FakeFetch()
      .reply({ status: 201, json: { inviteId: 'i1', token: 'tok', expiresAt: 'x' } })
      .reply({ status: 200, json: [{ inviteId: 'i1', label: 'Sam', expiresAt: 'x', used: false }] })
      .reply({ status: 204 });
    const api = createApi({ fetch: f.fetch });
    await api.createInvite('Sam');
    expect(await api.listInvites()).toHaveLength(1);
    await api.revokeInvite('i1');
    expect(f.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      'POST /api/invites',
      'GET /api/invites',
      'DELETE /api/invites/i1',
    ]);
    expect(JSON.parse(f.requests[0]!.body!)).toEqual({ label: 'Sam' });
  });

  it('failures throw AppError with the mapped code', async () => {
    const f = new FakeFetch()
      .reply({ status: 409, json: { error: 'already_claimed' } })
      .reply({ status: 0, networkError: true });
    const api = createApi({ fetch: f.fetch });
    await expect(api.claim(SLOT)).rejects.toMatchObject({ code: 'already_claimed' });
    const e = await api.claim(SLOT).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AppError);
    expect((e as AppError).code).toBe('host_offline');
  });
});

describe('mapApiError', () => {
  const rows: [ApiRoute, number, string | undefined, boolean, string][] = [
    ['login', 401, 'bad_credentials', false, 'login_failed'],
    ['login', 429, 'rate_limited', false, 'rate_limited'],
    ['logout', 401, undefined, false, 'session_expired'],
    ['createSlot', 401, undefined, false, 'session_expired'],
    ['createSlot', 401, 'unauthorized', true, 'link_invalid'],
    ['createSlot', 403, 'invite_used', true, 'already_claimed'],
    ['createSlot', 403, 'invite_expired', true, 'slot_expired'],
    ['createSlot', 429, 'too_many_slots', false, 'rate_limited'],
    ['createSlot', 429, 'rate_limited', false, 'rate_limited'],
    ['createSlot', 503, 'capacity', false, 'rate_limited'],
    ['claim', 404, 'slot_not_found', false, 'slot_not_found'],
    ['claim', 409, 'already_claimed', false, 'already_claimed'],
    ['claim', 410, 'slot_expired', false, 'slot_expired'],
    ['claim', 429, 'rate_limited', false, 'rate_limited'],
    ['turn', 403, 'bad_token', false, 'unexpected'],
    ['turn', 409, 'not_paired', false, 'unexpected'],
    ['turn', 429, 'slot_cap', false, 'connect_failed_relay_off'],
    ['turn', 429, 'rate_limited', false, 'rate_limited'],
    ['turn', 503, 'relay_disabled', false, 'connect_failed_relay_off'],
    ['createInvite', 401, undefined, false, 'session_expired'],
    ['listInvites', 401, undefined, false, 'session_expired'],
    ['revokeInvite', 401, undefined, false, 'session_expired'],
    ['revokeInvite', 404, 'not_found', false, 'unexpected'],
    // generic rows
    ['claim', 0, undefined, false, 'host_offline'],
    ['claim', 502, undefined, false, 'host_offline'],
    ['claim', 503, undefined, false, 'host_offline'],
    ['claim', 504, undefined, false, 'host_offline'],
    ['claim', 520, undefined, false, 'host_offline'],
    ['claim', 530, undefined, false, 'host_offline'],
    ['claim', 400, 'bad_request', false, 'unexpected'],
    ['claim', 403, 'bad_origin', false, 'unexpected'],
    ['claim', 405, 'method_not_allowed', false, 'unexpected'],
    ['claim', 413, 'too_large', false, 'unexpected'],
    ['claim', 500, undefined, false, 'unexpected'],
    ['login', 418, undefined, false, 'unexpected'],
  ];
  it.each(rows)('%s %i %s invite=%s -> %s', (route, status, code, inv, want) => {
    expect(mapApiError(route, status, code, inv)).toBe(want);
  });
});
