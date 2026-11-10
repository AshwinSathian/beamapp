// SINK-SW fix round 2: drain-before-closed, size check, open refusal, timeouts, id hygiene.
import { describe, expect, it } from 'vitest';
import { SW_OPEN_TIMEOUT_MS, StreamRegistry, handleStreamFetch, type WorkerToPage } from './streams';
import { SwStreamSink, type PortLike } from '../sinks/swstream';
import { portPair, tick } from '../sinks/testing/fakePort';
import { FakeClock } from '../engine/testing/loopback';

const req = (path: string) => new Request(`https://beam.example${path}`);
const buf = (n: number) => new Uint8Array(n).fill(7).buffer;

function setup(hwm = 8, size?: number) {
  const reg = new StreamRegistry({ highWaterMark: hwm });
  const out: WorkerToPage[] = [];
  const reply = (m: WorkerToPage) => out.push(m);
  reg.handleMessage(
    size === undefined ? { t: 'open', id: 'a', filename: 'f' } : { t: 'open', id: 'a', filename: 'f', size },
    reply,
  );
  const res = handleStreamFetch(reg, req('/_stream/a'))!;
  return { reg, out, reply, res };
}

describe('drain before closed', () => {
  it('end with queued bytes does not reply closed; cancel still replies cancelled; busy stays true', async () => {
    const { reg, out, reply, res } = setup();
    reg.handleMessage({ t: 'chunk', id: 'a', data: buf(4) }, reply);
    reg.handleMessage({ t: 'end', id: 'a' }, reply);
    expect(out.some((m) => m.t === 'closed')).toBe(false);
    expect(reg.busy).toBe(true);
    await res.body!.cancel();
    expect(out).toContainEqual({ t: 'cancelled', id: 'a' });
    expect(out.some((m) => m.t === 'closed')).toBe(false);
    expect(reg.busy).toBe(false);
  });

  it('closed arrives only after the last byte is read', async () => {
    const { reg, out, reply, res } = setup();
    reg.handleMessage({ t: 'chunk', id: 'a', data: buf(4) }, reply);
    reg.handleMessage({ t: 'end', id: 'a' }, reply);
    const r = res.body!.getReader();
    await r.read();
    await tick();
    expect(out).toContainEqual({ t: 'closed', id: 'a' });
    expect((await r.read()).done).toBe(true);
  });

  it('end of a zero-byte stream before the fetch still serves the download', async () => {
    const reg = new StreamRegistry();
    reg.handleMessage({ t: 'open', id: 'a', filename: 'f' }, () => undefined);
    reg.handleMessage({ t: 'end', id: 'a' }, () => undefined);
    const res = handleStreamFetch(reg, req('/_stream/a'))!;
    expect((await res.arrayBuffer()).byteLength).toBe(0);
  });

  it('close() through the sink rejects cancelled when the browser cancels with bytes queued', async () => {
    const reg = new StreamRegistry({ highWaterMark: 8 });
    const [page, worker] = portPair();
    const reply = (m: WorkerToPage) => worker.postMessage(m);
    worker.onmessage = (ev) => reg.handleMessage(ev.data as never, reply);
    let res!: Response;
    const s = await SwStreamSink.open({
      port: page,
      id: 'a',
      filename: 'f',
      sendOpen: (m) => reg.handleMessage(m, reply),
      startDownload: (u) => {
        res = handleStreamFetch(reg, req(u))!;
      },
    });
    await s.write(0, new Uint8Array(4));
    const closing = s.close();
    const caught = closing.catch((e: unknown) => e);
    await tick();
    await res.body!.cancel();
    expect(await caught).toMatchObject({ code: 'cancelled' });
  });
});

describe('size check', () => {
  it('a byte count that differs from the declared size errors the stream, no closed', async () => {
    const { reg, out, reply, res } = setup(8, 5);
    reg.handleMessage({ t: 'chunk', id: 'a', data: buf(4) }, reply);
    reg.handleMessage({ t: 'end', id: 'a' }, reply);
    await expect(res.arrayBuffer()).rejects.toBeTruthy();
    expect(out.some((m) => m.t === 'closed')).toBe(false);
    expect(reg.busy).toBe(false);
  });
});

describe('open refusal and hygiene', () => {
  it('refuses bad id, duplicate id and non-string filename with a refused reply', () => {
    const reg = new StreamRegistry();
    const out: WorkerToPage[] = [];
    const r = (m: WorkerToPage) => out.push(m);
    expect(reg.handleMessage({ t: 'open', id: 'a', filename: 'f' }, r)).toBe(true);
    expect(reg.handleMessage({ t: 'open', id: 'a', filename: 'f' }, r)).toBe(false);
    expect(reg.handleMessage({ t: 'open', id: 'b', filename: 5 as never }, r)).toBe(false);
    expect(reg.handleMessage({ t: 'open', id: '../x', filename: 'f' }, r)).toBe(false);
    expect(out.filter((m) => m.t === 'refused')).toHaveLength(3);
  });

  it('a page that ignores credit by more than hwm plus a chunk errors the stream', async () => {
    const { reg, reply, res } = setup(8);
    reg.handleMessage({ t: 'chunk', id: 'a', data: buf(65536 + 100) }, reply);
    reg.handleMessage({ t: 'chunk', id: 'a', data: buf(65536 + 100) }, reply);
    await expect(res.arrayBuffer()).rejects.toBeTruthy();
  });

  it('a finished entry keeps only a used marker (410)', async () => {
    const { reg, res } = setup();
    reg.handleMessage({ t: 'end', id: 'a' }, () => undefined);
    await res.arrayBuffer();
    expect(handleStreamFetch(reg, req('/_stream/a'))?.status).toBe(410);
    expect(reg.busy).toBe(false);
  });

  it('an entry opened but never fetched is errored and clears busy', () => {
    const clock = new FakeClock();
    const reg = new StreamRegistry({ clock });
    reg.handleMessage({ t: 'open', id: 'a', filename: 'f' }, () => undefined);
    expect(reg.busy).toBe(true);
    clock.advance(SW_OPEN_TIMEOUT_MS);
    expect(reg.busy).toBe(false);
    expect(handleStreamFetch(reg, req('/_stream/a'))?.status).toBe(410);
  });
});

describe('SwStreamSink bounded waits', () => {
  const base = (page: unknown, clock: FakeClock, extra: { sendOpen: () => void; sendPing?: () => void }) => ({
    port: page as PortLike,
    id: 'a',
    filename: 'f',
    startDownload: () => undefined,
    clock,
    ...extra,
  });

  it('open rejects write_failed when the worker never answers', async () => {
    const [page] = portPair();
    const clock = new FakeClock();
    const p = SwStreamSink.open(base(page, clock, { sendOpen: () => undefined }));
    const caught = p.catch((e: unknown) => e);
    clock.advance(SW_OPEN_TIMEOUT_MS);
    expect(await caught).toMatchObject({ code: 'write_failed' });
  });

  it('open rejects fast on refused', async () => {
    const [page, worker] = portPair();
    const clock = new FakeClock();
    const p = SwStreamSink.open(
      base(page, clock, { sendOpen: () => worker.postMessage({ t: 'refused', id: 'a' }) }),
    );
    await expect(p).rejects.toMatchObject({ code: 'write_failed' });
  });

  it('a write that never gets credit aborts after the timeout', async () => {
    const [page, worker] = portPair();
    const clock = new FakeClock();
    const p = SwStreamSink.open(
      base(page, clock, { sendOpen: () => worker.postMessage({ t: 'ready', id: 'a' }) }),
    );
    const s = await p;
    const w = s.write(0, new Uint8Array(1)).catch((e: unknown) => e);
    await tick();
    clock.advance(SW_OPEN_TIMEOUT_MS);
    expect(await w).toMatchObject({ code: 'write_failed' });
  });

  it('pings go through sendPing when given', async () => {
    const [page, worker] = portPair();
    const clock = new FakeClock();
    let n = 0;
    await SwStreamSink.open(
      base(page, clock, {
        sendOpen: () => worker.postMessage({ t: 'ready', id: 'a' }),
        sendPing: () => n++,
      }),
    );
    clock.advance(10_000);
    expect(n).toBe(1);
    expect((page.posted as { t: string }[]).some((m) => m.t === 'ping')).toBe(false);
  });
});
