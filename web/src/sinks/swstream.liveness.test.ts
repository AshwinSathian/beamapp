// FIX-SW-LIVENESS (audit S1, sinks.md 3): a service worker that dies mid-download must fail the sink instead of
// leaving writers waiting for credit forever.
import { describe, expect, it } from 'vitest';
import { SW_MISSED_PONGS, SwStreamSink } from './swstream';
import { StreamRegistry, handleStreamFetch, type PageToWorker, type WorkerToPage } from '../sw/streams';
import { portPair, tick } from './testing/fakePort';
import { FakeClock } from '../engine/testing/loopback';
import { P } from '../engine/params';

function wire() {
  const reg = new StreamRegistry({ highWaterMark: 4 });
  const [page, worker] = portPair();
  let alive = true;
  const reply = (m: WorkerToPage) => {
    if (alive) worker.postMessage(m);
  };
  worker.onmessage = (ev) => {
    if (alive) reg.handleMessage(ev.data as PageToWorker, reply);
  };
  const clock = new FakeClock();
  let res: Response | null = null;
  const open = () =>
    SwStreamSink.open({
      port: page,
      id: 'abc',
      filename: 'f.bin',
      sendOpen: (m) => reg.handleMessage(m, reply),
      startDownload: (url) => {
        res = handleStreamFetch(reg, new Request(`https://beam.example${url}`));
      },
      clock,
    });
  return {
    reg,
    page,
    clock,
    open,
    kill: () => {
      alive = false;
    },
    response: () => res!,
  };
}

/** Advances one keepalive interval and lets the port deliver. */
async function interval(clock: FakeClock): Promise<void> {
  clock.advance(P.sink.swKeepAliveMs);
  await tick();
}

describe('service-worker stream liveness', () => {
  it('pings carry the stream id; a live worker answers on the port, so a paused download never fails', async () => {
    const w = wire();
    const s = await w.open();
    // Nobody reads the download: credit stays spent, the writer waits, the worker is alive.
    void w.response();
    await tick();
    const pending = s.write(0, new Uint8Array(4)).then(() => s.write(4, new Uint8Array(4)));
    for (let i = 0; i < SW_MISSED_PONGS * 5; i++) await interval(w.clock);
    const pings = (w.page.posted as PageToWorker[]).filter((m) => m.t === 'ping');
    expect(pings.length).toBe(SW_MISSED_PONGS * 5);
    expect(pings.every((m) => 'id' in m && m.id === 'abc')).toBe(true);
    let settled = false;
    void pending.then(
      () => (settled = true),
      () => (settled = true),
    );
    await tick();
    expect(settled).toBe(false);
    await s.abort();
  });

  it('a worker that died fails the sink after SW_MISSED_PONGS unanswered pings; waiting writes reject', async () => {
    const w = wire();
    const s = await w.open();
    void w.response();
    await tick();
    await s.write(0, new Uint8Array(4)); // spends the credit
    const blocked = s.write(4, new Uint8Array(4)).catch((e: unknown) => e);
    w.kill();
    for (let i = 0; i < SW_MISSED_PONGS; i++) await interval(w.clock);
    let early = false;
    void blocked.then(() => (early = true));
    await tick();
    expect(early).toBe(false); // SW_MISSED_PONGS pings sent, not yet past the next deadline
    await interval(w.clock);
    expect(await blocked).toMatchObject({ code: 'write_failed' });
    await expect(s.write(8, new Uint8Array(1))).rejects.toMatchObject({ code: 'write_failed' });
    await expect(s.close()).rejects.toMatchObject({ code: 'write_failed' });
    // Stopped: no more pings once failed.
    const n = (w.page.posted as PageToWorker[]).filter((m) => m.t === 'ping').length;
    await interval(w.clock);
    await interval(w.clock);
    expect((w.page.posted as PageToWorker[]).filter((m) => m.t === 'ping').length).toBe(n);
  });

  it('one late pong resets the count', async () => {
    const w = wire();
    const s = await w.open();
    void w.response();
    await tick();
    const posted = () => (w.page.posted as PageToWorker[]).filter((m) => m.t === 'ping').length;
    // Drop answers to every ping but each SW_MISSED_PONGS-th: the sink must survive indefinitely.
    let k = 0;
    const deliver = w.page.onmessage!;
    w.page.onmessage = (ev) => {
      const m = ev.data as WorkerToPage;
      if (m.t === 'pong' && ++k % SW_MISSED_PONGS !== 0) return;
      deliver(ev);
    };
    for (let i = 0; i < SW_MISSED_PONGS * 6; i++) await interval(w.clock);
    expect(posted()).toBe(SW_MISSED_PONGS * 6);
    await expect(s.write(0, new Uint8Array(1))).resolves.toBeUndefined();
    await s.abort();
  });

  it('refused for the stream id (the worker no longer holds it) fails the sink at once', async () => {
    const w = wire();
    const s = await w.open();
    void w.response();
    await tick();
    await s.write(0, new Uint8Array(4));
    const blocked = s.write(4, new Uint8Array(1)).catch((e: unknown) => e);
    // The worker restarted with an empty registry: a ping for the id is refused.
    w.page.onmessage!({ data: { t: 'refused', id: 'abc' } satisfies WorkerToPage });
    expect(await blocked).toMatchObject({ code: 'write_failed' });
  });
});

describe('StreamRegistry ping', () => {
  it('ping without id is the capability probe: plain pong', () => {
    const out: WorkerToPage[] = [];
    new StreamRegistry().handleMessage({ t: 'ping' }, (m) => out.push(m));
    expect(out).toEqual([{ t: 'pong' }]);
  });

  it('ping {id} for a live stream answers on that stream port, whatever channel it came in on', () => {
    const reg = new StreamRegistry();
    const port: WorkerToPage[] = [];
    const global: WorkerToPage[] = [];
    reg.handleMessage({ t: 'open', id: 'a', filename: 'f' }, (m) => port.push(m));
    reg.handleMessage({ t: 'ping', id: 'a' }, (m) => global.push(m));
    expect(port).toContainEqual({ t: 'pong', id: 'a' });
    expect(global).toEqual([]);
  });

  it('ping {id} for an unknown or finished stream is refused on the incoming channel', () => {
    const reg = new StreamRegistry();
    const out: WorkerToPage[] = [];
    reg.handleMessage({ t: 'ping', id: 'zz' }, (m) => out.push(m));
    reg.handleMessage({ t: 'open', id: 'a', filename: 'f' }, () => undefined);
    reg.handleMessage({ t: 'error', id: 'a' }, () => undefined);
    reg.handleMessage({ t: 'ping', id: 'a' }, (m) => out.push(m));
    expect(out).toEqual([
      { t: 'refused', id: 'zz' },
      { t: 'refused', id: 'a' },
    ]);
  });

  it('a malformed id is ignored, never echoed', () => {
    const out: WorkerToPage[] = [];
    const reg = new StreamRegistry();
    reg.handleMessage({ t: 'ping', id: 'a/b' }, (m) => out.push(m));
    reg.handleMessage({ t: 'ping', id: 7 } as unknown as PageToWorker, (m) => out.push(m));
    expect(out).toEqual([]);
  });
});
