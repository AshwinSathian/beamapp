// E2E-CORE scenario 9 (docs/testing.md 3): the server is restarted while a transfer is running and the transfer
// completes byte-identical. Bytes travel peer to peer; only signalling dies, and the page must neither stop the
// transfer nor show an error for it. Uses fixtures' startServer() (its own server on :8793 with its own rate
// limits), never the shared webServer. The Review Focus 5 case (restart while two peers are still handshaking:
// both surface host_offline) is NET-SIGNAL's signalling.restart.test.ts.
import { hashDownload, startServer, test, expect } from './fixtures';
import {
  connect,
  createLink,
  failOnDialog,
  heading,
  noPickers,
  senderPage,
  watchCsp,
  WEBKIT_NO_P2P,
} from './helpers';

test.skip(({ browserName }) => browserName === 'webkit', WEBKIT_NO_P2P);

test('restart the server at about 15 %: the transfer completes and the bytes match', async ({
  browser,
  csp,
  makeFile,
  workdir,
}) => {
  test.setTimeout(240_000);
  const srv = await startServer(8793);
  try {
    const sender = await senderPage(browser, srv.url, csp);
    const ctx = await browser.newContext({ baseURL: srv.url, acceptDownloads: true });
    await watchCsp(ctx, csp);
    const receiver = await ctx.newPage();
    const check = failOnDialog(receiver, sender);
    await noPickers(receiver);
    const f = await makeFile('restart.bin', 160 * 1024 * 1024 + 9, 95);
    await connect(sender, receiver, await createLink(sender, [f.path]));
    const dl = receiver.waitForEvent('download');
    await receiver.getByRole('button', { name: 'Download' }).click();
    await sender.waitForFunction(() => {
      return Number(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow') ?? 0) >= 15;
    });
    await srv.restart();
    const d = await dl;
    expect(await hashDownload(d, workdir)).toBe(f.sha256);
    await expect(heading(receiver, 'Handed to your browser')).toBeVisible({ timeout: 90_000 });
    await expect(heading(sender, 'Sent')).toBeVisible({ timeout: 90_000 });
    check();
    await sender.context().close();
    await ctx.close();
  } finally {
    await srv.stop();
  }
});
