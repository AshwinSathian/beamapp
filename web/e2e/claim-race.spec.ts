// Review Focus 4 (implementation-plan.md): two tabs of the same receiver open the link at once, exactly one claim
// wins and the other shows already_claimed.
import { test, expect } from './fixtures';
import { createLink, heading, noPickers, release, watchCsp } from './helpers';

test('two devices press Receive at the same time: one wins, one is told the link was opened', async ({
  sender,
  receiver,
  browser,
  makeFile,
  csp,
}) => {
  await noPickers(receiver);
  const f = await makeFile('race.bin', 800, 64);
  const link = await createLink(sender, [f.path]);
  const ctx = await browser.newContext();
  await watchCsp(ctx, csp);
  const second = await ctx.newPage();
  await Promise.all([receiver.goto(link), second.goto(link)]);
  const a = receiver.getByRole('button', { name: 'Receive' });
  const b = second.getByRole('button', { name: 'Receive' });
  await expect(a).toBeVisible();
  await expect(b).toBeVisible();
  await Promise.all([a.click(), b.click()]);

  const won = (p: typeof receiver) => heading(p, 'Waiting for the sender to allow you');
  const lost = (p: typeof receiver) => heading(p, 'This link was already opened');
  await expect(won(receiver).or(lost(receiver))).toBeVisible();
  await expect(won(second).or(lost(second))).toBeVisible();
  const results = await Promise.all([
    won(receiver).count(),
    lost(receiver).count(),
    won(second).count(),
    lost(second).count(),
  ]);
  const winners = results[0] + results[2];
  const losers = results[1] + results[3];
  expect({ winners, losers }).toEqual({ winners: 1, losers: 1 });
  await expect(sender.getByRole('alertdialog')).toHaveCount(1); // the sender is asked about exactly one device
  await sender.getByRole('alertdialog').getByRole('button', { name: 'Deny' }).click(); // the dialog is modal: close it before leaving the page
  await ctx.close();
  await release(sender, receiver);
});
