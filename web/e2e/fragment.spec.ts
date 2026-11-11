// Threat T4 (security.md): the key in the link fragment never leaves the browser. During a REAL transfer, on the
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

  const f = await makeFile('secret.bin', 200_000, 63);
  const link = await createLink(sender, [f.path]);
  const key = link.split('#')[1]!;
  expect(key).toMatch(/^[\w-]{22}$/);

  const leaks: string[] = [];
  const look = (what: string, s: string) => {
    if (s.includes(key)) leaks.push(`${what}: ${s.slice(0, 80)}`);
  };
  for (const p of [sender, receiver]) {
    p.on('request', async (r) => {
      look('url', r.url());
      look('post', r.postData() ?? '');
      for (const [k, v] of Object.entries(await r.allHeaders().catch(() => ({})))) look(`header ${k}`, v);
    });
    p.on('websocket', (w) => {
      look('ws url', w.url());
      w.on('framesent', (e) => look('ws frame', typeof e.payload === 'string' ? e.payload : ''));
    });
    p.on('console', (m) => look('console', m.text()));
    p.on('pageerror', (e) => look('pageerror', e.message));
  }

  await connect(sender, receiver, link);
  const dl = receiver.waitForEvent('download');
  await receiver.getByRole('button', { name: 'Download' }).click();
  expect(await hashDownload(await dl, workdir)).toBe(f.sha256);
  await expect(heading(sender, 'Sent')).toBeVisible();

  expect(leaks).toEqual([]);
  expect(new URL(receiver.url()).hash).toBe('');
  const seen = await receiver.evaluate(
    () => (window as unknown as { __seen: { what: string; url: string; hash: string }[] }).__seen,
  );
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.filter((s) => s.hash !== '')).toEqual([]); // nothing was fetched while the fragment still showed
  expect(seen.filter((s) => s.url.includes(key))).toEqual([]);
  check();
  await release(sender, receiver);
});
