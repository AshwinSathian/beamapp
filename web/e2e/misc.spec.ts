// UI-MISC gallery (/?gallery&misc): axe, overflow, text handling.
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures';

const SIZES = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'narrow', width: 320, height: 640 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;

for (const size of SIZES) {
  test(`misc gallery ${size.name}: no axe violations, no horizontal scroll`, async ({ receiver }) => {
    await receiver.setViewportSize({ width: size.width, height: size.height });
    await receiver.goto('/?gallery&misc');
    await expect(receiver.getByRole('heading', { name: 'Gallery: misc' })).toBeVisible();
    // Reveal animations start at opacity 0; axe samples colours mid-animation otherwise.
    await expect
      .poll(() =>
        receiver.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length),
      )
      .toBe(0);
    const res = await new AxeBuilder({ page: receiver })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(res.violations).toEqual([]);
    expect(await receiver.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  });
}

test('text: note is text (no HTML, no links); composer counts bytes and flags the limit', async ({
  receiver,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  await receiver.goto('/?gallery&misc');
  const pre = receiver.locator('#g-text pre');
  await expect(pre).toContainText('<b>not bold</b>');
  expect(await pre.locator('a, b').count()).toBe(0);
  await receiver.getByRole('button', { name: 'Copy text', exact: true }).click();
  await expect(receiver.locator('.toast', { hasText: /Text copied|Press Ctrl\+C/ })).toBeVisible();

  const boxes = receiver.getByLabel('Text to send');
  await expect(boxes.first()).toHaveAccessibleDescription(/^0\.\d KB of 32 KB$/);
  await expect(boxes.nth(1)).toHaveAttribute('aria-invalid', 'true');
  await expect(boxes.nth(1)).toHaveAccessibleDescription('That’s over 32 KB. Send it as a file instead.');
  await expect(receiver.getByTestId('composer-ready')).toHaveText('Over the limit');
  await boxes.nth(1).fill('short');
  await expect(receiver.getByTestId('composer-ready')).toHaveText('Ready');
});

test('segmented control: pressed state follows the choice', async ({ receiver }) => {
  await receiver.goto('/?gallery&misc');
  const text = receiver.getByRole('button', { name: 'Text', exact: true });
  await expect(receiver.getByRole('button', { name: 'Files', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await text.click();
  await expect(text).toHaveAttribute('aria-pressed', 'true');
  await expect(receiver.getByTestId('seg-value')).toHaveText('text');
});

for (const size of SIZES.filter((s) => s.name !== 'narrow')) {
  test.describe(`misc baselines ${size.name}`, () => {
    // Baselines exist only for darwin Chromium and Firefox (Q53).
    test.skip(
      ({ browserName }) => process.platform !== 'darwin' || !['chromium', 'firefox'].includes(browserName),
      'baselines: darwin chromium/firefox only',
    );
    test('misc gallery', async ({ receiver }) => {
      await receiver.emulateMedia({ reducedMotion: 'reduce' });
      await receiver.setViewportSize({ width: size.width, height: size.height });
      await receiver.goto('/?gallery&misc');
      await expect(receiver.getByRole('heading', { name: 'Gallery: misc' })).toBeVisible();
      await receiver.evaluate(() => document.fonts.ready);
      await expect(receiver).toHaveScreenshot(`misc-${size.name}.png`, {
        fullPage: true,
        animations: 'disabled',
        maxDiffPixelRatio: 0.002,
      });
    });
  });
}
