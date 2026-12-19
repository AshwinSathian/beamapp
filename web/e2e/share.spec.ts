// UI-SHARE gallery (/?gallery&share): axe, overflow, local QR, link text, code names, allow prompt behaviour.
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures';

const SIZES = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'narrow', width: 320, height: 640 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;

for (const size of SIZES) {
  test(`share gallery ${size.name}: no axe violations, no horizontal scroll`, async ({ receiver }) => {
    await receiver.setViewportSize({ width: size.width, height: size.height });
    await receiver.goto('/?gallery&share');
    await expect(receiver.getByRole('heading', { name: 'Gallery: share' })).toBeVisible();
    await expect(receiver.locator('.qr path')).toHaveCount(1);
    const res = await new AxeBuilder({ page: receiver })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(res.violations).toEqual([]);
    expect(await receiver.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  });
}

test('QR is a local SVG path; the link is selectable text; no network beyond the app', async ({
  receiver,
}) => {
  const external: string[] = [];
  receiver.on('request', (r) => {
    if (
      !r.url().startsWith('http://localhost') &&
      !r.url().startsWith('http://127.0.0.1') &&
      !r.url().startsWith('data:')
    )
      external.push(r.url());
  });
  await receiver.goto('/?gallery&share');
  const qr = receiver.getByRole('img', { name: 'QR code for the link' });
  await expect(qr.locator('path')).toHaveCount(1);
  expect(await qr.locator('canvas, img').count()).toBe(0);
  const link = receiver.locator('.link');
  await expect(link).toHaveAttribute('translate', 'no');
  await expect(link).toContainText('#Zx81PqT4mNv0Lw2kHs6dGa');
  expect(await link.evaluate((e) => getComputedStyle(e).userSelect)).toBe('all');
  expect(external).toEqual([]);
});

test('code: five tiles, visible lower-case names are the accessible text', async ({ receiver }) => {
  await receiver.goto('/?gallery&share');
  // Names on one line under the tiles (owner-changes 10, audit U1); the tiles and the dots are aria-hidden.
  const code = receiver.locator('#g-code').getByRole('list').first();
  await expect(code.getByRole('listitem')).toHaveText(['fox·', 'cactus·', 'bicycle·', 'lemon·', 'kite']);
  await expect(code.locator('[aria-hidden="true"]')).toHaveCount(4);
  await expect(receiver.locator('#g-code .tiles[aria-hidden="true"] .glyph').first()).toHaveText('🦊');
  await expect(receiver.locator('#g-code .tiles .glyph')).toHaveCount(
    5 * (await receiver.locator('#g-code .sas').count()),
  );
});

test('code: at 320 px no name breaks inside a word', async ({ receiver }) => {
  await receiver.setViewportSize({ width: 320, height: 800 });
  await receiver.goto('/?gallery&share');
  const items = receiver.locator('#g-code .names li');
  await expect(items.first()).toBeVisible();
  // One line each: an item's height stays under two line boxes, whatever the name.
  for (const h of await items.evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)),
  ))
    expect(h).toBeLessThan(1.5);
});

test('copy field: copies and toasts', async ({ receiver, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  await receiver.goto('/?gallery&share');
  await receiver.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(receiver.locator('.toast', { hasText: /Link copied|Press Ctrl\+C/ })).toBeVisible();
});

test('allow prompt: title focus, no default, described by the body only, Esc denies', async ({
  receiver,
}) => {
  await receiver.goto('/?gallery&share');
  await receiver.getByRole('button', { name: 'Open allow prompt', exact: true }).click();
  const dlg = receiver.getByRole('alertdialog', { name: 'Someone opened your link' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('heading', { name: 'Someone opened your link' })).toBeFocused();
  // axe samples colours mid-fade (@starting-style opacity), which reads below the static contrast.
  await expect.poll(() => dlg.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  await expect(dlg).toHaveAccessibleDescription(
    'If they read out the same five symbols, allow them to receive 3 files.',
  );
  await expect(dlg.getByRole('button')).toHaveText(['Deny', 'Allow']);
  const res = await new AxeBuilder({ page: receiver }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
  expect(res.violations).toEqual([]);
  await receiver.keyboard.press('Enter');
  await expect(dlg).toBeVisible();
  await receiver.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  await expect(receiver.getByTestId('allow-result')).toHaveText('Denied');
  await receiver.getByRole('button', { name: 'Open allow prompt (note)' }).click();
  await expect(receiver.getByRole('alertdialog')).toHaveAccessibleDescription(
    /allow them to receive your note\.$/,
  );
  await receiver.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(receiver.getByTestId('allow-result')).toHaveText('Allowed');
});

for (const size of SIZES.filter((s) => s.name !== 'narrow')) {
  test.describe(`share baselines ${size.name}`, () => {
    // Baselines exist only for darwin Chromium and Firefox (Q53).
    test.skip(
      ({ browserName }) => process.platform !== 'darwin' || !['chromium', 'firefox'].includes(browserName),
      'baselines: darwin chromium/firefox only',
    );
    test.beforeEach(async ({ receiver }) => {
      await receiver.emulateMedia({ reducedMotion: 'reduce' });
      await receiver.setViewportSize({ width: size.width, height: size.height });
      await receiver.goto('/?gallery&share');
      await expect(receiver.locator('.qr path')).toHaveCount(1);
      await receiver.evaluate(() => document.fonts.ready);
    });
    test('share gallery', async ({ receiver }) => {
      await expect(receiver).toHaveScreenshot(`share-${size.name}.png`, {
        fullPage: true,
        animations: 'disabled',
        maxDiffPixelRatio: 0.002,
      });
    });
    test('allow prompt', async ({ receiver }) => {
      await receiver.getByRole('button', { name: 'Open allow prompt', exact: true }).click();
      await expect(receiver.getByRole('alertdialog')).toBeVisible();
      await expect(receiver).toHaveScreenshot(`share-allow-${size.name}.png`, {
        animations: 'disabled',
        maxDiffPixelRatio: 0.002,
      });
    });
  });
}
