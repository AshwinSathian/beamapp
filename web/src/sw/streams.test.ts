// Contract tests for the service-worker stream core (SINK-SW). Rules: sinks.md 3 and the streams.ts header.
import { describe, expect, it } from 'vitest';
import {
  STREAM_PREFIX,
  StreamRegistry,
  contentDisposition,
  handleStreamFetch,
  streamHeaders,
  type WorkerToPage,
} from './streams';
import { P } from '../engine/params';

const req = (path: string, init?: RequestInit) => new Request(`https://beam.example${path}`, init);

function open(reg: StreamRegistry, id: string, filename = 'a.bin', size?: number) {
  const replies: WorkerToPage[] = [];
  reg.handleMessage(
    size === undefined ? { t: 'open', id, filename } : { t: 'open', id, filename, size },
    (m) => replies.push(m),
  );
  return replies;
}

describe('headers', () => {
  it('contentDisposition percent-encodes per RFC 5987', () => {
    expect(contentDisposition('a b.txt')).toBe("attachment; filename*=UTF-8''a%20b.txt");
    expect(contentDisposition('résumé (1).pdf')).toBe(
      "attachment; filename*=UTF-8''r%C3%A9sum%C3%A9%20%281%29.pdf",
    );
    expect(contentDisposition("it's*.txt")).toBe("attachment; filename*=UTF-8''it%27s%2A.txt");
    expect(contentDisposition('"x";\r\n.txt')).toBe("attachment; filename*=UTF-8''%22x%22%3B%0D%0A.txt");
  });
  it('streamHeaders is the fixed set; Content-Length only with a size', () => {
    const h = streamHeaders('a.bin', 42);
    expect(Object.fromEntries(h)).toEqual({
      'content-type': 'application/octet-stream',
      'content-disposition': "attachment; filename*=UTF-8''a.bin",
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
      'cache-control': 'no-store',
      'content-length': '42',
    });
    expect(streamHeaders('a.bin').has('content-length')).toBe(false);
  });
});

describe('fetch routing', () => {
  it('other paths -> null (network)', () => {
    expect(handleStreamFetch(new StreamRegistry(), req('/assets/app.js'))).toBeNull();
    expect(STREAM_PREFIX).toBe('/_stream/');
  });
  it('unknown id -> 404', () => {
    expect(handleStreamFetch(new StreamRegistry(), req('/_stream/nope'))?.status).toBe(404);
  });
  it('range request -> 416 even for a known id', () => {
    const reg = new StreamRegistry();
    open(reg, 'id1');
    expect(handleStreamFetch(reg, req('/_stream/id1', { headers: { Range: 'bytes=0-' } }))?.status).toBe(416);
  });
  it('non-GET -> 405', () => {
    const reg = new StreamRegistry();
    open(reg, 'id1');
    expect(handleStreamFetch(reg, req('/_stream/id1', { method: 'POST' }))?.status).toBe(405);
  });
  it('second fetch of the same id -> 410', () => {
    const reg = new StreamRegistry();
    open(reg, 'id1');
    expect(handleStreamFetch(reg, req('/_stream/id1'))?.status).toBe(200);
    expect(handleStreamFetch(reg, req('/_stream/id1'))?.status).toBe(410);
  });
});

describe('streaming', () => {
  it('open replies ready; response carries the fixed headers', () => {
    const reg = new StreamRegistry();
    expect(open(reg, 'id1', 'photo.jpg', 3)).toEqual([{ t: 'ready', id: 'id1' }]);
    const res = handleStreamFetch(reg, req('/_stream/id1'))!;
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-length')).toBe('3');
    expect(res.headers.get('content-disposition')).toBe("attachment; filename*=UTF-8''photo.jpg");
  });

  it('pull grants credit equal to desiredSize (default high-water mark from params)', async () => {
    const reg = new StreamRegistry();
    const replies = open(reg, 'id1');
    const res = handleStreamFetch(reg, req('/_stream/id1'))!;
    const reader = res.body!.getReader();
    const pending = reader.read();
    await new Promise((r) => setTimeout(r, 0));
    expect(replies).toContainEqual({ t: 'credit', id: 'id1', bytes: P.sink.swHighWaterBytes });
    reg.handleMessage({ t: 'chunk', id: 'id1', data: new Uint8Array([1, 2, 3]).buffer }, () => undefined);
    const r = await pending;
    expect(Array.from(r.value!)).toEqual([1, 2, 3]);
  });

  it('chunks then end deliver the exact bytes and reply closed', async () => {
    const reg = new StreamRegistry({ highWaterMark: 4 });
    const replies = open(reg, 'id1');
    const res = handleStreamFetch(reg, req('/_stream/id1'))!;
    const reply = (m: WorkerToPage) => replies.push(m);
    reg.handleMessage({ t: 'chunk', id: 'id1', data: new Uint8Array([1, 2]).buffer }, reply);
    reg.handleMessage({ t: 'chunk', id: 'id1', data: new Uint8Array([3]).buffer }, reply);
    reg.handleMessage({ t: 'end', id: 'id1' }, reply);
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([1, 2, 3]);
    expect(replies).toContainEqual({ t: 'closed', id: 'id1' });
    expect(reg.busy).toBe(false);
  });

  it('error makes the download fail (stream errors), no truncated success', async () => {
    const reg = new StreamRegistry();
    open(reg, 'id1');
    const res = handleStreamFetch(reg, req('/_stream/id1'))!;
    reg.handleMessage({ t: 'chunk', id: 'id1', data: new Uint8Array([1]).buffer }, () => undefined);
    reg.handleMessage({ t: 'error', id: 'id1' }, () => undefined);
    await expect(res.arrayBuffer()).rejects.toBeTruthy();
    expect(reg.busy).toBe(false);
  });

  it('browser cancel replies cancelled', async () => {
    const reg = new StreamRegistry();
    const replies = open(reg, 'id1');
    const res = handleStreamFetch(reg, req('/_stream/id1'))!;
    await res.body!.cancel();
    expect(replies).toContainEqual({ t: 'cancelled', id: 'id1' });
    expect(reg.busy).toBe(false);
  });
});

describe('ping and busy', () => {
  it('ping -> pong', () => {
    const out: WorkerToPage[] = [];
    new StreamRegistry().handleMessage({ t: 'ping' }, (m) => out.push(m));
    expect(out).toEqual([{ t: 'pong' }]);
  });
  it('busy while a stream is open, until it ends', () => {
    const reg = new StreamRegistry();
    const out: WorkerToPage[] = [];
    reg.handleMessage({ t: 'busy' }, (m) => out.push(m));
    open(reg, 'id1');
    reg.handleMessage({ t: 'busy' }, (m) => out.push(m));
    handleStreamFetch(reg, req('/_stream/id1'));
    reg.handleMessage({ t: 'end', id: 'id1' }, () => undefined);
    reg.handleMessage({ t: 'busy' }, (m) => out.push(m));
    expect(out).toEqual([
      { t: 'busy', busy: false },
      { t: 'busy', busy: true },
      { t: 'busy', busy: false },
    ]);
  });
});
