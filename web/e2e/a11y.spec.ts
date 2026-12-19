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

// A Firefox run once timed out waiting for the download (2026-12-19, not reproduced in 15 runs): keep the trace.
test.use({ trace: 'retain-on-failure' });

test('axe: every screen of a real transfer, sender and receiver', async ({
  sender,
  receiver,
  makeFile,
  browserName,
}) => {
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
  test.skip(browserName === 'webkit', WEBKIT_NO_P2P); // the rest needs the data channel
  await sender.getByRole('alertdialog').getByRole('button', { name: 'Allow' }).click();
  await expect(heading(receiver, '1 file, 150 kB')).toBeFocused();
  await settled(receiver);
  await axeClean(receiver); // review
  const errors: string[] = [];
  receiver.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  const dl = receiver.waitForEvent('download', { timeout: 30_000 });
  await receiver.getByRole('button', { name: 'Download' }).click();
  await dl.catch(async (e: unknown) => {
    // Say where each end stopped, so a rare failure is diagnosable from the report alone.
    const h1 = async (p: typeof receiver) => (await p.locator('h1').allInnerTexts()).join(' | ');
    throw new Error(
      `no download within 30 s; receiver: ${await h1(receiver)}; sender: ${await h1(sender)}; ` +
        `receiver console errors: ${JSON.stringify(errors)}; ${String(e)}`,
    );
  });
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
