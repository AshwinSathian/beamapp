// SCR-SENDER fix round 2: timers on the sender screens (gallery states, fake clock) and the bidi-safe device name.
import { test, expect } from './fixtures';

const slow = /^Still trying\./;
const fast = /^Finding the quickest route/;

test('rate_limited: Try again is disabled with a countdown, enabled after 60 s', async ({ receiver }) => {
  await receiver.clock.install();
  await receiver.goto('/?gallery&send=error-rate');
  const again = receiver.getByRole('button', { name: /^Try again/ });
  await expect(again).toBeDisabled();
  await expect(again).toContainText('01:00');
  await receiver.clock.runFor(61_000);
  await expect(again).toBeEnabled();
  await expect(again).toHaveText(/^\s*Try again\s*$/);
});

test('connecting: the slow lead appears after 8 s', async ({ receiver }) => {
  await receiver.clock.install();
  await receiver.goto('/?gallery&send=connecting');
  await expect(receiver.getByText(fast)).toBeVisible();
  await receiver.clock.fastForward(9000);
  await expect(receiver.getByText(slow)).toBeVisible();
});

test('offering: the receiver is reviewing, so the lead never turns into "Still trying"', async ({
  receiver,
}) => {
  await receiver.clock.install();
  await receiver.goto('/?gallery&send=offering');
  await expect(receiver.getByText(fast)).toBeVisible();
  await receiver.clock.fastForward(20_000);
  await expect(receiver.getByText(fast)).toBeVisible();
  await expect(receiver.getByText(slow)).toHaveCount(0);
});

test('the device name is isolated and kept out of translation', async ({ receiver }) => {
  await receiver.goto('/?gallery&send=connecting');
  await expect(receiver.locator('h1 bdi[translate=no]')).toHaveText('Chrome on Android');
});
