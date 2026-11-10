// Extra SINK-SW hardening tests (security.md T-sw): hostile ids, names and opener binding.
import { describe, expect, it } from 'vitest';
import { StreamRegistry, contentDisposition, handleStreamFetch } from './streams';

const req = (path: string, headers: Record<string, string> = {}) =>
  new Request(`https://beam.example${path}`, { headers });
const noop = () => undefined;

describe('SW hardening', () => {
  it('rejects ids outside the b64u alphabet', () => {
    const reg = new StreamRegistry();
    const out: unknown[] = [];
    reg.handleMessage({ t: 'open', id: '../x', filename: 'a' }, (m) => out.push(m));
    reg.handleMessage({ t: 'open', id: 'a b', filename: 'a' }, (m) => out.push(m));
    expect(out).toEqual([
      { t: 'refused', id: '../x' },
      { t: 'refused', id: 'a b' },
    ]);
    expect(reg.busy).toBe(false);
  });
  it('a fetch from another client is refused (403) and does not burn the id; navigation and opener pass', () => {
    const reg = new StreamRegistry();
    reg.handleMessage({ t: 'open', id: 'id1', filename: 'a' }, noop, 'opener');
    expect(handleStreamFetch(reg, req('/_stream/id1'), 'other')?.status).toBe(403);
    expect(handleStreamFetch(reg, req('/_stream/id1'), 'opener')?.status).toBe(200);
    reg.handleMessage({ t: 'open', id: 'id2', filename: 'a' }, noop, 'opener');
    expect(handleStreamFetch(reg, req('/_stream/id2'), '')?.status).toBe(200); // navigation: empty clientId
  });
  it('a range request does not burn the id', () => {
    const reg = new StreamRegistry();
    reg.handleMessage({ t: 'open', id: 'id1', filename: 'a' }, noop);
    expect(handleStreamFetch(reg, req('/_stream/id1', { Range: 'bytes=0-' }))?.status).toBe(416);
    expect(handleStreamFetch(reg, req('/_stream/id1'))?.status).toBe(200);
  });
  it('sanitises the filename and never emits raw header text', () => {
    const reg = new StreamRegistry();
    reg.handleMessage({ t: 'open', id: 'id1', filename: 'a/../b\r\nX: y.txt' }, noop);
    const cd = handleStreamFetch(reg, req('/_stream/id1'))!.headers.get('content-disposition')!;
    expect(cd).toMatch(/^attachment; filename\*=UTF-8''[A-Za-z0-9%._-]+$/);
    expect(cd).not.toContain('/');
  });
  it('lone surrogates do not throw', () => {
    expect(contentDisposition('a\uD800b')).toBe("attachment; filename*=UTF-8''a%EF%BF%BDb");
  });
});
