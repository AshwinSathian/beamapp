// E2E-CORE scenario 7 (docs/testing.md 3): opening a receive link without clicking Receive never calls /claim
// (a link preview or a prefetching messenger must not use the link up), opens no WebSocket, and the link still
// works afterwards. Also: the link opened by a bot-like GET leaves the slot claimable by the real click.
import { test, expect } from './fixtures';
import { connect, createLink, heading, noPickers, release } from './helpers';

test('open without clicking Receive: no /claim, no WebSocket; the link then still works', async ({
  sender,
  receiver,
  makeFile,
}) => {
  await noPickers(receiver);
  const f = await makeFile('p.bin', 500, 62);
  const link = await createLink(sender, [f.path]);

  const api: string[] = [];
  const sockets: string[] = [];
  receiver.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/')) api.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });
  receiver.on('websocket', (w) => sockets.push(w.url()));
  await receiver.goto(link);
  await expect(heading(receiver, 'Someone is sending you files')).toBeVisible();
  await receiver.waitForTimeout(2_500); // longer than any prefetch or idle timer would take
  expect(api).toEqual([]);
  expect(sockets).toEqual([]);
  await expect(sender.getByRole('alertdialog')).toHaveCount(0); // the sender saw nobody

  await connect(sender, receiver, link); // the real click claims it
  expect(api.some((c) => c.endsWith('/claim'))).toBe(true);
  expect(sockets).toHaveLength(1);
  await release(sender, receiver);
});
