// Threats T1/T3 (security.md, key confidentiality): the key in the link fragment never leaves the browser. During a REAL transfer, on the
// receiver and the sender: no request URL, Referer, WebSocket URL, console line or page error contains the key, no
// API call is made before the fragment has been stripped from the address bar, and a fetch is never made with the
// fragment still showing. (Server logs are not readable from here; the server never receives a fragment, and
// api.ts sends referrerPolicy 'strict-origin', Q60.)
import { hashDownload, test, expect } from './fixtures';
import { connect, createLink, failOnDialog, heading, noPickers, release, WEBKIT_NO_P2P } from './helpers';

test.skip(({ browserName }) => browserName === 'webkit', WEBKIT_NO_P2P);

test('the key never appears in a request, a Referer, a socket URL or the console', async ({
  sender,
  receiver,
  makeFile,
  workdir,
}) => {
  const check = failOnDialog(receiver);
  await noPickers(receiver);
  // Record location.hash at the moment of every fetch / WebSocket / XHR the page makes.
  await receiver.addInitScript(() => {
    const seen: { what: string; url: string; hash: string }[] = [];
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    const f = window.fetch.bind(window);
    window.fetch = (...a: Parameters<typeof fetch>) => {
      seen.push({
        what: 'fetch',
        url: String(a[0] instanceof Request ? a[0].url : a[0]),
        hash: location.hash,
      });
      return f(...a);
    };
    const WS = window.WebSocket;
    window.WebSocket = class extends WS {
      constructor(u: string | URL, p?: string | string[]) {
        seen.push({ what: 'ws', url: String(u), hash: location.hash });
        super(u, p);
      }
    } as typeof WebSocket;
  });

  // Listeners go on BEFORE createLink: the sender's signalling socket and console output start there.
  const bufs: [string, string][] = [];
  const pending: Promise<void>[] = [];
  const rec = (what: string, v: string) => void bufs.push([what, v]);
  for (const p of [sender, receiver]) {
    p.on('request', (r) => {
      rec('url', r.url());
      rec('post', r.postData() ?? '');
      pending.push(
        r.allHeaders().then(
          (h) => Object.entries(h).forEach(([k, v]) => rec(`header ${k}`, v)),
          () => undefined,
        ),
      );
    });
    p.on('websocket', (w) => {
      rec('ws url', w.url());
      w.on('framesent', (e) =>
        rec('ws frame', typeof e.payload === 'string' ? e.payload : e.payload.toString('latin1')),
      );
    });
    p.on('console', (m) => rec('console', m.text()));
    p.on('pageerror', (e) => rec('pageerror', e.message));
  }

  const f = await makeFile('secret.bin', 200_000, 63);
  const link = await createLink(sender, [f.path]);
  const key = link.split('#')[1]!;
  expect(key).toMatch(/^[\w-]{22}$/);
  const raw = Buffer.from(key, 'base64url');
  expect(raw).toHaveLength(16);
  const forms = [key, raw.toString('hex'), raw.toString('base64'), raw.toString('base64').replace(/=+$/, '')];

  await connect(sender, receiver, link);
  const dl = receiver.waitForEvent('download');
  await receiver.getByRole('button', { name: 'Download' }).click();
  expect(await hashDownload(await dl, workdir)).toBe(f.sha256);
  await expect(heading(sender, 'Sent')).toBeVisible();

  await Promise.all(pending);
  const leaks = bufs
    .filter(([, v]) => forms.some((k) => v.includes(k)))
    .map(([what, v]) => `${what}: ${v.slice(0, 80)}`);
  expect(bufs.length).toBeGreaterThan(0);
  expect(leaks).toEqual([]);
  expect(new URL(receiver.url()).hash).toBe('');
  const seen = await receiver.evaluate(
    () => (window as unknown as { __seen: { what: string; url: string; hash: string }[] }).__seen,
  );
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.filter((s) => s.hash !== '')).toEqual([]); // nothing was fetched while the fragment still showed
  expect(seen.filter((s) => forms.some((k) => s.url.includes(k)))).toEqual([]);
  check();
  await release(sender, receiver);
});
