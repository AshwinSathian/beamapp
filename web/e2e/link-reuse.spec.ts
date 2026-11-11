// E2E-CORE scenario 6 (docs/testing.md 3): a link that was used cannot be used again. Once for a link another
// device already claimed (the first receiver is still waiting), once for a link whose transfer has finished.
import { test, expect } from './fixtures';
import { connect, createLink, failOnDialog, heading, noPickers, release, WEBKIT_NO_P2P } from './helpers';

test.skip(({ browserName }) => browserName === 'webkit', WEBKIT_NO_P2P);

test('a finished transfer: the same link on another device is refused', async ({
  sender,
  receiver,
  browser,
  makeFile,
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
  const other = await ctx.newPage();
  await other.goto(link);
  await other.getByRole('button', { name: 'Receive' }).click();
  // the slot is closed (or still marked claimed): either way the link no longer works and nothing is delivered
  await expect(
    other.getByRole('heading', { level: 1, name: /already opened|doesn’t work|expired/ }),
  ).toBeVisible();
  await expect(other.getByRole('button', { name: 'Download' })).toHaveCount(0);
  await ctx.close();
  check();
  await release(sender, receiver);
});
