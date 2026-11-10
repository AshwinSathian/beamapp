// SINK-SW fix round 3: credit stays bounded against a bursty reader; worker-side failures reach the page.
import { describe, expect, it } from 'vitest';
import {
  SW_OPEN_TIMEOUT_MS,
  StreamRegistry,
  handleStreamFetch,
  type PageToWorker,
  type WorkerToPage,
} from './streams';
import { SwStreamSink, type PortLike } from '../sinks/swstream';
import { FakeClock } from '../engine/testing/loopback';

const macro = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const req = (path: string) => new Request(`https://beam.example${path}`);

/** Real sink <-> real registry, one macrotask each way so stale credit really does overtake chunks. */
function wire(reg: StreamRegistry, onChunk?: (n: number) => void) {
  let pageOn: ((ev: { data: unknown }) => void) | null = null;
  const toPage = (m: WorkerToPage) => void setTimeout(() => pageOn?.({ data: m }), 0);
  const port: PortLike = {
    postMessage: (m) => {
      const c = structuredClone(m) as PageToWorker;
      if (c.t === 'chunk') onChunk?.(c.data.byteLength);
      setTimeout(() => reg.handleMessage(c, toPage), 0);
    },
    get onmessage() {
      return pageOn;
    },
    set onmessage(f) {
      pageOn = f;
    },
  };
  return { port, toPage };
}

async function openSink(
  reg: StreamRegistry,
  clock: FakeClock,
  size: number | undefined,
  fetchIt: boolean,
  onChunk?: (n: number) => void,
) {
  const { port, toPage } = wire(reg, onChunk);
  let res: Response | null = null;
  const sink = await SwStreamSink.open({
    port,
    id: 'aaaa',
    filename: 'f',
    ...(size === undefined ? {} : { size }),
    clock,
    sendOpen: (m) => void setTimeout(() => reg.handleMessage(m, toPage, 'c1'), 0),
    startDownload: (u) => {
      if (fetchIt) res = handleStreamFetch(reg, req(u), 'c1');
    },
  });
  return { sink, res: () => res };
}

describe('absolute credit is bounded', () => {
  it('a bursty reader gets hundreds of chunks byte-exactly without an overrun error and a bounded queue', async () => {
    const chunk = 1000;
    const hwm = 4 * chunk;
    const N = 300;
    const reg = new StreamRegistry({ highWaterMark: hwm });
    const clock = new FakeClock();
    let sent = 0;
    let read = 0;
    let maxQueued = 0;
    const { sink, res } = await openSink(reg, clock, N * chunk, true, (n) => {
      sent += n;
      maxQueued = Math.max(maxQueued, sent - read);
    });
    const reader = res()!.body!.getReader();
    let failed: unknown = null;
    const writer = (async () => {
      for (let i = 0; i < N; i++) await sink.write(i * chunk, new Uint8Array(chunk).fill(i & 255));
      await sink.close();
    })().catch((e: unknown) => (failed = e));
    const rd = (async () => {
      for (;;) {
        for (let i = 0; i < 4; i++) await macro(); // stall, then drain what is queued in a burst
        for (let i = 0; i < 8; i++) {
          const r = await reader.read();
          if (r.done) return;
          read += r.value.byteLength;
        }
      }
    })().catch((e: unknown) => (failed ??= e));
    await Promise.all([writer, rd]);
    expect(failed).toBeNull();
    expect(read).toBe(N * chunk);
    expect(maxQueued).toBeLessThanOrEqual(hwm + 2 * chunk);
  });
});

describe('worker-side failures reach the page', () => {
  it('a download that is never fetched rejects close() after SW_OPEN_TIMEOUT_MS', async () => {
    const clock = new FakeClock();
    const swClock = new FakeClock();
    const reg2 = new StreamRegistry({ highWaterMark: 1 << 16, clock: swClock });
    const { sink } = await openSink(reg2, clock, 10, false);
    await macro();
    await macro();
    swClock.advance(SW_OPEN_TIMEOUT_MS + 1); // the worker gives up on the unfetched entry
    await macro();
    await macro();
    clock.advance(10 * SW_OPEN_TIMEOUT_MS);
    const caught = sink
      .write(0, new Uint8Array(10))
      .then(() => sink.close())
      .catch((e: unknown) => e);
    for (let i = 0; i < 10; i++) await macro();
    clock.advance(10 * SW_OPEN_TIMEOUT_MS);
    expect(await caught).toMatchObject({ code: 'write_failed' });
  });

  it('a size mismatch at end rejects close()', async () => {
    const reg = new StreamRegistry({ highWaterMark: 1 << 16 });
    const clock = new FakeClock();
    const { sink, res } = await openSink(reg, clock, 100, true);
    void res()!
      .body!.getReader()
      .read()
      .catch(() => undefined);
    await sink.write(0, new Uint8Array(10));
    await expect(sink.close()).rejects.toMatchObject({ code: 'write_failed' });
  });
});
