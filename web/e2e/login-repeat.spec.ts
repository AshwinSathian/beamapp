import { expect, test } from './fixtures';

// The same login_failed twice in a row must return focus and re-announce (copy.md 5 login: every failure).
test('login: a repeated identical error hides while busy and refocuses the field', async ({ receiver }) => {
  await receiver.goto('/?gallery&misc');
  const field = receiver.getByLabel('Passphrase');
  const line = receiver.getByText('That passphrase didn’t match. Try again.');
  await expect(line).toBeVisible();
  await expect(field).toBeFocused();
  await receiver.getByRole('button', { name: 'Toggle busy' }).click();
  await expect(line).toHaveCount(0);
  await expect(field).not.toHaveAttribute('aria-invalid', 'true');
  await expect(receiver.getByRole('button', { name: 'Signing in…' })).toBeVisible();
  await receiver.getByRole('button', { name: 'Toggle busy' }).click();
  await expect(line).toBeVisible();
  await expect(field).toBeFocused();
});
