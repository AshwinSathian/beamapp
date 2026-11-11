// E2E-CORE scenario 11 (docs/testing.md 3): axe finds nothing on the screens of a REAL send and receive, on both
// ends (WCAG 2.0/2.1/2.2 A and AA). The gallery states (every other screen, both widths) are checked by
// sender.spec, receiver.spec, owner.spec, share.spec, misc.spec, files.spec, beam.spec and visual.spec.
import { test, expect } from './fixtures';
import {
  axeClean,
  createdLink,
  failOnDialog,
  heading,
  noPickers,
  release,
  settled,
  WEBKIT_NO_P2P,
} from './helpers';

test('axe: every screen of a real transfer, sender and receiver', async ({
  sender,
  receiver,
  makeFile,
  browserName,
}) => {
  test.skip(browserName === 'webkit', WEBKIT_NO_P2P); // the last screens need the data channel
  const check = failOnDialog(receiver);
  await noPickers(receiver);
  await settled(sender);
  await axeClean(sender); // owner home
  const f = await makeFile('a11y.bin', 150_000, 71);
  await sender.locator('input[type=file]:not([webkitdirectory])').setInputFiles([f.path]);
  await expect(sender.getByRole('button', { name: 'Create link' })).toBeVisible();
  await settled(sender);
  await axeClean(sender); // review
  const link = await createdLink(sender);
  await settled(sender);
  await axeClean(sender); // share card

  await receiver.goto(link);
  await expect(heading(receiver, 'Someone is sending you files')).toBeFocused();
  await settled(receiver);
  await axeClean(receiver); // receive landing
  await receiver.getByRole('button', { name: 'Receive' }).click();
  await expect(heading(receiver, 'Waiting for the sender to allow you')).toBeFocused();
  await expect(receiver.locator('.sas li')).toHaveCount(5);
  await settled(receiver);
  await axeClean(receiver); // symbols
  await expect(sender.getByRole('alertdialog')).toBeVisible();
  await settled(sender);
  await axeClean(sender); // allow dialog
  await sender.getByRole('alertdialog').getByRole('button', { name: 'Allow' }).click();
  await expect(heading(receiver, '1 file, 150 kB')).toBeFocused();
  await settled(receiver);
  await axeClean(receiver); // review
  const dl = receiver.waitForEvent('download');
  await receiver.getByRole('button', { name: 'Download' }).click();
  await dl;
  await expect(heading(receiver, 'Handed to your browser')).toBeVisible();
  await expect(heading(sender, 'Sent')).toBeVisible();
  await settled(receiver);
  await settled(sender);
  await axeClean(receiver); // done
  await axeClean(sender); // sent
  check();
  await release(sender, receiver);
});

test('axe: the not-found page', async ({ receiver }) => {
  await receiver.goto('/i/short');
  await settled(receiver);
  await axeClean(receiver);
});
