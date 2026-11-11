// UI-BEAM gallery (/?gallery&beam): axe, overflow, progress semantics, announcements, focus and motion.
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures';

const SIZES = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'narrow', width: 320, height: 640 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;

for (const size of SIZES) {
  test(`beam gallery ${size.name}: no axe violations, no horizontal scroll`, async ({ receiver }) => {
    await receiver.setViewportSize({ width: size.width, height: size.height });
    await receiver.goto('/?gallery&beam');
    await expect(receiver.getByRole('heading', { name: 'Gallery: beam' })).toBeVisible();
    const res = await new AxeBuilder({ page: receiver })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(res.violations).toEqual([]);
    expect(await receiver.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  });
}

test('fill track is a progressbar with value and text; other tracks are not', async ({ receiver }) => {
  await receiver.goto('/?gallery&beam');
  const bar = receiver.getByRole('progressbar', { name: 'Transfer progress' }).first();
  await expect(bar).toHaveAttribute('aria-valuenow', '64');
  await expect(bar).toHaveAttribute('aria-valuetext', '64%, 1.10 of 1.72 GB');
  await expect(bar).toHaveAttribute('aria-valuemin', '0');
  await expect(bar).toHaveAttribute('aria-valuemax', '100');
  // three fill tracks: fixed, reconnecting, live
  await expect(receiver.getByRole('progressbar', { name: 'Transfer progress' })).toHaveCount(3);
  await expect(receiver.getByRole('group', { name: 'Connection' })).toHaveCount(9);
});

test('live region speaks only when a 10% boundary is crossed', async ({ receiver }) => {
  await receiver.goto('/?gallery&beam');
  const live = receiver.locator('#g-live [aria-live="polite"]');
  await expect(live).toHaveText('');
  await receiver.getByRole('button', { name: '+1%' }).click(); // 5%
  await expect(live).toHaveText('');
  await receiver.getByRole('button', { name: '+10%' }).click(); // 15%
  await expect(live).toHaveText('15 percent sent');
  await receiver.getByRole('button', { name: '+1%' }).click(); // 16%, same bucket
  await expect(receiver.locator('#g-live [role="progressbar"]')).toHaveAttribute('aria-valuenow', '16');
  await expect(live).toHaveText('15 percent sent');
});

test('fill animates transform only, bar leaves the sender side', async ({ receiver }) => {
  await receiver.goto('/?gallery&beam');
  const fill = receiver.locator('#g-live [role="progressbar"] > span');
  const r = await fill.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { prop: cs.transitionProperty, origin: cs.transformOrigin, inline: el.getAttribute('style') };
  });
  expect(r.prop).toBe('transform');
  expect(r.origin.startsWith('0px')).toBe(true);
});

test('finishing pulses the far node once and does not redraw the fill', async ({ receiver }) => {
  await receiver.goto('/?gallery&beam');
  await receiver.getByRole('button', { name: 'Finish' }).click();
  await expect(receiver.locator('#g-live .nto')).toHaveClass(/b-arrive/);
  await expect(receiver.locator('#g-live .fill')).not.toHaveClass(/b-beam-draw/);
  await expect(receiver.locator('#g-live [role="progressbar"]')).toHaveCount(0);
});

test('StageHeader: focus on mount, lead described, others not focused', async ({ receiver }) => {
  await receiver.goto('/?gallery&beam');
  const h = receiver.getByRole('heading', { name: 'Focused on mount' });
  await expect(h).toBeFocused();
  await expect(h).toHaveAccessibleDescription('Read together with the heading.');
  await expect(receiver.getByRole('heading', { name: 'Connecting to Chrome on Android' })).not.toBeFocused();
});

test('reduced motion: glint hidden, waiting node breathes', async ({ receiver }) => {
  await receiver.emulateMedia({ reducedMotion: 'reduce' });
  await receiver.goto('/?gallery&beam');
  await expect(receiver.locator('.glint').first()).toBeHidden();
  const name = await receiver
    .locator('.nto.b-wait-pulse')
    .first()
    .evaluate((e) => getComputedStyle(e).animationName);
  expect(name).toBe('b-wait-pulse');
});

test('motion: glint runs and travels the measured track width', async ({ receiver }) => {
  await receiver.goto('/?gallery&beam');
  const g = receiver.locator('.glint').first();
  await expect(g).toBeVisible();
  expect(await g.evaluate((e) => getComputedStyle(e).animationName)).toBe('b-glint');
  const w = await g.evaluate((e) => (e.parentElement as HTMLElement).style.getPropertyValue('--track-w'));
  expect(w).toMatch(/^\d+(\.\d+)?px$/);
});

for (const size of SIZES.filter((s) => s.name !== 'narrow')) {
  test.describe(`beam baselines ${size.name}`, () => {
    // Baselines exist only for darwin Chromium and Firefox (Q53).
    test.skip(
      ({ browserName }) => process.platform !== 'darwin' || !['chromium', 'firefox'].includes(browserName),
      'baselines: darwin chromium/firefox only',
    );
    test('beam gallery', async ({ receiver }) => {
      await receiver.emulateMedia({ reducedMotion: 'reduce' });
      await receiver.setViewportSize({ width: size.width, height: size.height });
      await receiver.goto('/?gallery&beam');
      await expect(receiver.getByRole('heading', { name: 'Gallery: beam' })).toBeVisible();
      await receiver.evaluate(() => document.fonts.ready);
      await expect(receiver).toHaveScreenshot(`beam-${size.name}.png`, {
        fullPage: true,
        animations: 'disabled',
        maxDiffPixelRatio: 0.002,
      });
    });
  });
}
