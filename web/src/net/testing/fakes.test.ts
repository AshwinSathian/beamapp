// Self-tests for the net test doubles (they must be right for the contract tests to mean anything).
import { describe, expect, it } from 'vitest';
import { FakeFetch } from './fakeFetch';
import { FakeWebSocket } from './fakeWebSocket';

describe('FakeFetch', () => {
  it('records requests and answers in script order', async () => {
    const f = new FakeFetch().reply({ status: 201, json: { a: 1 } }).reply({ status: 204 });
    const r1 = await f.fetch('/x', {
      method: 'post',
      body: '{}',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(r1.status).toBe(201);
    expect(await r1.json()).toEqual({ a: 1 });
    expect((await f.fetch('/y')).status).toBe(204);
    expect(f.requests.map((r) => [r.method, r.url, r.headers['content-type'] ?? null])).toEqual([
      ['POST', '/x', 'application/json'],
      ['GET', '/y', null],
    ]);
  });
  it('network errors reject with TypeError; unscripted calls reject', async () => {
    const f = new FakeFetch().reply({ status: 0, networkError: true });
    await expect(f.fetch('/a')).rejects.toBeInstanceOf(TypeError);
    await expect(f.fetch('/b')).rejects.toThrow('no reply scripted');
  });
});

describe('FakeWebSocket', () => {
  it('drives open, messages and close', () => {
    FakeWebSocket.reset();
    const ws = new FakeWebSocket('wss://x/ws');
    const events: string[] = [];
    ws.onopen = () => events.push('open');
    ws.onmessage = (e) => events.push(`msg:${String(e.data)}`);
    ws.onclose = (e) => events.push(`close:${e.code}`);
    expect(() => ws.send('early')).toThrow();
    ws.serverOpen();
    ws.send('{"t":"join"}');
    ws.serverSend({ t: 'joined' });
    ws.serverClose(1006);
    ws.serverClose(1000); // ignored after close
    expect(events).toEqual(['open', 'msg:{"t":"joined"}', 'close:1006']);
    expect(ws.sentJson).toEqual([{ t: 'join' }]);
    expect(FakeWebSocket.last).toBe(ws);
  });
  it('client close records the code', () => {
    const ws = new FakeWebSocket('u');
    ws.serverOpen();
    ws.close(1000, 'bye');
    expect(ws.closedByClient).toEqual({ code: 1000, reason: 'bye' });
    expect(ws.readyState).toBe(3);
  });
});
