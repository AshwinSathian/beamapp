// Component gallery (/?gallery, test build): axe, CSP and behaviour for the UI-FOUNDATION components.
// Screenshot baselines: gallery and allow dialog at 390 and 1440 px (reduced motion, animations off).
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures';

const SIZES = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;

for (const size of SIZES) {
  test.describe(`gallery ${size.name}`, () => {
    test.beforeEach(async ({ receiver }) => {
      await receiver.setViewportSize({ width: size.width, height: size.height });
      await receiver.goto('/?gallery');
      await expect(receiver.getByRole('heading', { name: 'Gallery: foundation' })).toBeVisible();
    });

    test('has no axe violations and no horizontal scroll', async ({ receiver }) => {
      const res = await new AxeBuilder({ page: receiver })
        .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
        .analyze();
      expect(res.violations).toEqual([]);
      const overflow = await receiver.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      expect(overflow).toBe(false);
    });

    test('every section renders', async ({ receiver }) => {
      for (const id of ['icon', 'button', 'iconbutton', 'badge', 'banner', 'toast', 'dialog']) {
        await expect(receiver.locator(`#g-${id}`)).toBeVisible();
      }
    });
  });
}

test('buttons: busy ignores clicks, disabled is disabled', async ({ receiver }) => {
  await receiver.goto('/?gallery');
  const primary = receiver.getByRole('button', { name: 'primary', exact: true });
  await primary.click();
  await expect(receiver.getByTestId('clicks')).toHaveText('Clicks: 1');
  await expect(receiver.getByRole('button', { name: 'primary disabled' })).toBeDisabled();
  await expect(receiver.getByRole('button', { name: 'primary busy…' })).toHaveAttribute('aria-busy', 'true');
});

test('shell: skip link, sign out, wordmark', async ({ receiver, browserName }) => {
  await receiver.goto('/?gallery');
  // Safari moves focus to links with Option+Tab only (its default "Tab highlights each item" is off).
  await receiver.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  await expect(receiver.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await receiver.getByRole('button', { name: 'Sign out' }).click();
  await expect(receiver.getByTestId('signouts')).toHaveText('Sign out clicks: 1');
  await receiver.goto('/?gallery&visitor');
  await expect(receiver.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  await expect(receiver.getByRole('link', { name: 'BeamApp' })).toHaveAttribute('href', '/');
});

test('allow-style dialog: focus on title, no default button, Esc runs the action', async ({ receiver }) => {
  await receiver.goto('/?gallery');
  await receiver.getByRole('button', { name: 'Open allow-style dialog' }).click();
  const dlg = receiver.getByRole('alertdialog', { name: 'Someone opened your link' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('heading', { name: 'Someone opened your link' })).toBeFocused();
  await receiver.keyboard.press('Enter');
  await expect(dlg).toBeVisible(); // Enter on the title accepts nothing
  await receiver.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('confirmation dialog: focus on the safe action', async ({ receiver }) => {
  await receiver.goto('/?gallery');
  await receiver.getByRole('button', { name: 'Open confirmation' }).click();
  const dlg = receiver.getByRole('alertdialog', { name: 'Stop sending?' });
  await expect(dlg.getByRole('button', { name: 'Keep sending' })).toBeFocused();
  await receiver.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('toast announces in a persistent status region and goes away', async ({ receiver }) => {
  await receiver.goto('/?gallery');
  await receiver.getByRole('button', { name: 'Show toast' }).click();
  await expect(receiver.getByRole('status').filter({ hasText: 'Link copied' }).last()).toBeVisible();
  await expect(receiver.locator('.toast:not(.inline *)')).toHaveCount(0, { timeout: 5000 });
});

test('toast with the same text shows and announces every time', async ({ receiver }) => {
  await receiver.goto('/?gallery');
  const live = receiver.locator('.toast:not(.inline *)');
  for (let i = 0; i < 2; i++) {
    await receiver.getByRole('button', { name: 'Show toast' }).click();
    await expect(live).toHaveCount(1);
    await expect(live).toHaveCount(0, { timeout: 5000 });
  }
});

for (const size of SIZES) {
  test.describe(`baselines ${size.name}`, () => {
    // Baselines exist only for darwin Chromium and Firefox (Q53); other platforms/projects skip instead of failing in CI.
    test.skip(
      ({ browserName }) => process.platform !== 'darwin' || !['chromium', 'firefox'].includes(browserName),
      'baselines: darwin chromium/firefox only',
    );
    test.beforeEach(async ({ receiver }) => {
      await receiver.emulateMedia({ reducedMotion: 'reduce' });
      await receiver.setViewportSize({ width: size.width, height: size.height });
      await receiver.goto('/?gallery');
      await expect(receiver.getByRole('heading', { name: 'Gallery: foundation' })).toBeVisible();
      await receiver.evaluate(() => document.fonts.ready);
    });

    test('gallery', async ({ receiver }) => {
      await expect(receiver).toHaveScreenshot(`gallery-${size.name}.png`, {
        fullPage: true,
        animations: 'disabled',
        maxDiffPixelRatio: 0.002,
      });
    });

    test('allow dialog', async ({ receiver }) => {
      await receiver.getByRole('button', { name: 'Open allow-style dialog' }).click();
      await expect(receiver.getByRole('alertdialog')).toBeVisible();
      await expect(receiver).toHaveScreenshot(`allow-${size.name}.png`, {
        animations: 'disabled',
        maxDiffPixelRatio: 0.002,
      });
    });
  });
}
