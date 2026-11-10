// Contract tests for the page side of the service-worker stream (SINK-SW), wired to a real StreamRegistry over
// fake ports. Rules: sinks.md 3 and the swstream.ts header.
import { describe, expect, it } from 'vitest';
import { SwStreamSink, newStreamId } from './swstream';
import { StreamRegistry, handleStreamFetch, type PageToWorker, type WorkerToPage } from '../sw/streams';
import { portPair, tick } from './testing/fakePort';
import { FakeClock } from '../engine/testing/loopback';
import { P } from '../engine/params';

function wire(hwm = 8) {
  const reg = new StreamRegistry({ highWaterMark: hwm });
  const [page, worker] = portPair();
  const reply = (m: WorkerToPage) => worker.postMessage(m);
  worker.onmessage = (ev) => reg.handleMessage(ev.data as PageToWorker, reply);
  const downloads: string[] = [];
  let response: Response | null = null;
  const startDownload = (url: string) => {
    downloads.push(url);
    response = handleStreamFetch(reg, new Request(`https://beam.example${url}`));
  };
  const sendOpen = (msg: PageToWorker) => reg.handleMessage(msg, reply);
  return { reg, page, worker, downloads, startDownload, sendOpen, response: () => response! };
}

describe('newStreamId', () => {
  it('is 22 base64url chars and unique', () => {
    const a = newStreamId();
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(newStreamId()).not.toBe(a);
  });
});

describe('SwStreamSink', () => {
  it('open waits for ready then starts the download at /_stream/<id>', async () => {
    const w = wire();
    await SwStreamSink.open({
      port: w.page,
      id: 'abc',
      filename: 'f.bin',
      size: 5,
      sendOpen: w.sendOpen,
      startDownload: w.startDownload,
    });
    expect(w.downloads).toEqual(['/_stream/abc']);
    expect(w.response().headers.get('content-length')).toBe('5');
  });

  it('bytes written arrive in the download in order; close resolves on closed', async () => {
    const w = wire(4);
    const s = await SwStreamSink.open({
      port: w.page,
      id: 'abc',
      filename: 'f.bin',
      sendOpen: w.sendOpen,
      startDownload: w.startDownload,
    });
    const body = w.response().arrayBuffer();
    await s.write(0, new Uint8Array([1, 2, 3]));
    await s.write(3, new Uint8Array([4, 5, 6, 7, 8]));
    await s.close();
    expect(Array.from(new Uint8Array(await body))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('never posts a chunk without credit (backpressure)', async () => {
    const w = wire(4);
    const s = await SwStreamSink.open({
      port: w.page,
      id: 'abc',
      filename: 'f.bin',
      sendOpen: w.sendOpen,
      startDownload: w.startDownload,
    });
    // nobody reads the body: after the first credit is spent, the next write must wait
    await s.write(0, new Uint8Array(4));
    let second = false;
    void s.write(4, new Uint8Array(4)).then(() => (second = true));
    for (let i = 0; i < 5; i++) await tick();
    const chunks = (w.page.posted as PageToWorker[]).filter((m) => m.t === 'chunk');
    expect(chunks).toHaveLength(1);
    expect(second).toBe(false);
  });

  it('non-contiguous offsets reject with bad_offset', async () => {
    const w = wire();
    const s = await SwStreamSink.open({
      port: w.page,
      id: 'abc',
      filename: 'f.bin',
      sendOpen: w.sendOpen,
      startDownload: w.startDownload,
    });
    await expect(s.write(1, new Uint8Array(1))).rejects.toMatchObject({ code: 'bad_offset' });
  });

  it('abort errors the download', async () => {
    const w = wire();
    const s = await SwStreamSink.open({
      port: w.page,
      id: 'abc',
      filename: 'f.bin',
      sendOpen: w.sendOpen,
      startDownload: w.startDownload,
    });
    const body = w.response().arrayBuffer();
    await s.write(0, new Uint8Array([1]));
    await s.abort();
    await expect(body).rejects.toBeTruthy();
  });

  it('a browser-cancelled download rejects later writes with cancelled', async () => {
    const w = wire();
    const s = await SwStreamSink.open({
      port: w.page,
      id: 'abc',
      filename: 'f.bin',
      sendOpen: w.sendOpen,
      startDownload: w.startDownload,
    });
    await w.response().body!.cancel();
    await tick();
    await expect(s.write(0, new Uint8Array(1))).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('pings every swKeepAliveMs while open and stops after close', async () => {
    const w = wire();
    const clock = new FakeClock();
    const s = await SwStreamSink.open({
      port: w.page,
      id: 'abc',
      filename: 'f.bin',
      sendOpen: w.sendOpen,
      startDownload: w.startDownload,
      clock,
    });
    const pings = () => (w.page.posted as PageToWorker[]).filter((m) => m.t === 'ping').length;
    clock.advance(P.sink.swKeepAliveMs * 2);
    expect(pings()).toBe(2);
    void w.response().arrayBuffer();
    await s.close();
    clock.advance(P.sink.swKeepAliveMs * 3);
    expect(pings()).toBe(2);
  });
});

describe('SwStreamSink buffer ownership', () => {
  async function opened() {
    const w = wire(1 << 20);
    const s = await SwStreamSink.open({
      port: w.page,
      id: 'own',
      filename: 'f.bin',
      sendOpen: w.sendOpen,
      startDownload: w.startDownload,
    });
    return { w, s, body: w.response().arrayBuffer() };
  }

  it('a whole-buffer chunk is transferred (zero copy): the caller sees it detached', async () => {
    const { s, body } = await opened();
    const data = new Uint8Array([1, 2, 3]);
    await s.write(0, data);
    expect(data.byteLength).toBe(0);
    await s.close();
    expect(Array.from(new Uint8Array(await body))).toEqual([1, 2, 3]);
  });

  it('a view into a larger buffer is copied, never detaching the caller buffer', async () => {
    const { s, body } = await opened();
    const big = new Uint8Array([9, 1, 2, 3, 9]);
    await s.write(0, big.subarray(1, 4));
    expect(big.byteLength).toBe(5);
    expect(Array.from(big)).toEqual([9, 1, 2, 3, 9]);
    await s.close();
    expect(Array.from(new Uint8Array(await body))).toEqual([1, 2, 3]);
  });
});
