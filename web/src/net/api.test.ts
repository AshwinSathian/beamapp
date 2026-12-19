// Contract tests for api.ts (NET-API). Routes: server.md 2 and 6. Mapping: header of api.ts.
import { describe, expect, it } from 'vitest';
import { createApi, mapApiError, type ApiRoute } from './api';
import { AppError } from '../flows/errors';
import { FakeFetch } from './testing/fakeFetch';

const SLOT = 'S'.repeat(22);

describe('requests', () => {
  it('origin is prefixed when given', async () => {
    const f = new FakeFetch().reply({ status: 200, json: { receiverToken: 'R'.repeat(22) } });
    await createApi({ fetch: f.fetch, origin: 'https://beam.example' }).claim(SLOT);
    expect(f.requests[0]!.url).toBe(`https://beam.example/api/slots/${SLOT}/claim`);
  });

  // ADR-0013: anyone may create a slot, with no credential of any kind.
  it('createSlot sends no Authorization header and no body', async () => {
    const f = new FakeFetch().reply({
      status: 201,
      json: { slotId: SLOT, senderToken: 'T'.repeat(22), expiresAt: '2026-11-10T12:00:00Z' },
    });
    const r = await createApi({ fetch: f.fetch }).createSlot();
    expect(r.slotId).toBe(SLOT);
    expect(f.requests[0]).toMatchObject({ url: '/api/slots', method: 'POST' });
    expect(f.requests[0]!.headers.authorization).toBeUndefined();
    expect(f.requests[0]!.body).toBeNull();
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
  const rows: [ApiRoute, number, string | undefined, string][] = [
    ['createSlot', 401, undefined, 'unexpected'],
    ['createSlot', 429, 'too_many_slots', 'rate_limited'],
    ['createSlot', 429, 'rate_limited', 'rate_limited'],
    ['createSlot', 503, 'capacity', 'rate_limited'],
    ['claim', 404, 'slot_not_found', 'slot_not_found'],
    ['claim', 409, 'already_claimed', 'already_claimed'],
    ['claim', 410, 'slot_expired', 'slot_expired'],
    ['claim', 429, 'rate_limited', 'rate_limited'],
    ['turn', 403, 'bad_token', 'unexpected'],
    ['turn', 409, 'not_paired', 'unexpected'],
    ['turn', 429, 'slot_cap', 'connect_failed_relay_off'],
    // per-minute or per-day relay limit (rate.turnPerDayPerIp): the relay is off for this address for now
    ['turn', 429, 'rate_limited', 'connect_failed_relay_off'],
    ['turn', 503, 'relay_disabled', 'connect_failed_relay_off'],
    // generic rows
    ['claim', 0, undefined, 'host_offline'],
    ['claim', 502, undefined, 'host_offline'],
    ['claim', 503, undefined, 'host_offline'],
    ['claim', 504, undefined, 'host_offline'],
    ['claim', 520, undefined, 'host_offline'],
    ['claim', 530, undefined, 'host_offline'],
    ['claim', 400, 'bad_request', 'unexpected'],
    ['claim', 403, 'bad_origin', 'unexpected'],
    ['claim', 405, 'method_not_allowed', 'unexpected'],
    ['claim', 413, 'too_large', 'unexpected'],
    ['claim', 500, undefined, 'unexpected'],
    ['claim', 418, undefined, 'unexpected'],
  ];
  it.each(rows)('%s %i %s -> %s', (route, status, code, want) => {
    expect(mapApiError(route, status, code)).toBe(want);
  });
});
