// E2E-CORE scenario 6 (docs/testing.md 3): a link whose transfer has finished cannot be used again on another
// device. (The claimed-while-waiting case is claim-race.spec.ts; a real expiry is a fixme in proto-mismatch.)
import { test, expect } from './fixtures';
import {
  connect,
  createLink,
  failOnDialog,
  heading,
  noPickers,
  release,
  watchCsp,
  WEBKIT_NO_P2P,
} from './helpers';

test.skip(({ browserName }) => browserName === 'webkit', WEBKIT_NO_P2P);

test('a finished transfer: the same link on another device is refused', async ({
  sender,
  receiver,
  browser,
  makeFile,
  csp,
}) => {
  const check = failOnDialog(receiver);
  await noPickers(receiver);
  const f = await makeFile('once.bin', 2000, 61);
  const link = await createLink(sender, [f.path]);
  await connect(sender, receiver, link);
  const dl = receiver.waitForEvent('download');
  await receiver.getByRole('button', { name: 'Download' }).click();
  await dl;
  await expect(heading(sender, 'Sent')).toBeVisible();

  const ctx = await browser.newContext();
  await watchCsp(ctx, csp);
  const other = await ctx.newPage();
  await other.goto(link);
  await other.getByRole('button', { name: 'Receive' }).click();
  // the finished slot is gone (slot_expired, copy.md 9) or still marked claimed: either way the link no longer works and nothing is delivered
  await expect(other.getByRole('heading', { level: 1, name: /already opened|has expired/ })).toBeVisible();
  await expect(other.getByRole('button', { name: 'Download' })).toHaveCount(0);
  await ctx.close();
  check();
  await release(sender, receiver);
});
