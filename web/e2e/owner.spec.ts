// SCR-OWNER: visitor home, login (inline error, rate limit line, success), sign out, not found, axe, CSP.
// Only one real wrong passphrase per test run: the server counts failures per IP (5 per 15 min).
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect, OWNER_PASSPHRASE } from './fixtures';

const SIZES = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'narrow', width: 320, height: 640 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;
const PAGES = [
  { id: 'visitor', path: '/', heading: 'This BeamApp belongs to someone else' },
  { id: 'login', path: '/login', heading: 'Sign in to send' },
  { id: 'not-found', path: '/i/short', heading: 'Nothing here' },
] as const;

async function settled(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length))
    .toBe(0);
}

for (const size of SIZES) {
  for (const p of PAGES) {
    test(`${p.id} ${size.name}: axe, no horizontal scroll, focus on heading`, async ({ receiver }) => {
      await receiver.setViewportSize({ width: size.width, height: size.height });
      await receiver.goto(p.path);
      const h1 = receiver.getByRole('heading', { level: 1, name: p.heading });
      await expect(h1).toBeFocused();
      await settled(receiver);
      const res = await new AxeBuilder({ page: receiver })
        .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
        .analyze();
      expect(res.violations).toEqual([]);
      expect(await receiver.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    });
  }
}

test('visitor link leads to login; wrong passphrase is inline and refocuses; right one reaches owner home; sign out', async ({
  receiver,
}) => {
  await receiver.goto('/');
  await receiver.getByRole('link', { name: 'Owner sign in' }).click();
  await expect(receiver).toHaveURL(/\/login$/);
  const field = receiver.getByLabel('Passphrase');
  await field.fill('definitely wrong');
  await receiver.getByRole('button', { name: 'Sign in' }).click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  await expect(field).toHaveAccessibleDescription('That passphrase didn’t match. Try again.');
  await field.fill(OWNER_PASSPHRASE);
  await receiver.getByRole('button', { name: 'Sign in' }).click();
  await expect(receiver).toHaveURL(/\/$/);
  await expect(receiver.getByRole('button', { name: 'Sign out' })).toBeVisible();
  // The passphrase is not left anywhere in the page.
  expect(await receiver.evaluate(() => document.documentElement.outerHTML.includes('correct horse'))).toBe(
    false,
  );
  await receiver.reload(); // session cookie survives
  await expect(receiver.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await receiver.getByRole('button', { name: 'Sign out' }).click();
  await expect(
    receiver.getByRole('heading', { level: 1, name: 'This BeamApp belongs to someone else' }),
  ).toBeVisible();
  await expect(receiver.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
});

test.describe('without the service worker', () => {
  // WebKit: route() does not see requests from a page the service worker controls (Q69).
  test.use({ serviceWorkers: 'block' });
  test('429 shows the rate limit line with a countdown and blocks another try', async ({ receiver }) => {
    let posts = 0;
    await receiver.route('**/api/login', (r) => {
      posts++;
      return r.fulfill({ status: 429, contentType: 'application/json', body: '{"error":"rate_limited"}' });
    });
    await receiver.goto('/login');
    const field = receiver.getByLabel('Passphrase');
    await field.fill('x');
    await receiver.getByRole('button', { name: 'Sign in' }).click();
    await expect(receiver.getByText('Wait a minute, then try again.')).toBeVisible();
    await expect(receiver.getByText(/^Try again in \d+ s\.$/)).toBeVisible();
    // The button is disabled for the cooldown (not busy); Enter in the field must not post either.
    await expect(receiver.getByRole('button', { name: 'Sign in' })).toBeDisabled();
    await field.fill('y');
    await field.press('Enter');
    expect(posts).toBe(1);
  });
});

test('a dead server shows the host_offline screen with Try again', async ({ receiver }) => {
  await receiver.route('**/api/session', (r) => r.abort());
  await receiver.goto('/');
  await expect(
    receiver.getByRole('heading', { level: 1, name: 'BeamApp can’t reach its server' }),
  ).toBeFocused();
  await receiver.unroute('**/api/session');
  await receiver.getByRole('button', { name: 'Try again' }).click();
  await expect(
    receiver.getByRole('heading', { level: 1, name: 'This BeamApp belongs to someone else' }),
  ).toBeVisible();
});

test('a receive link makes no session request and the fragment leaves the URL', async ({ receiver }) => {
  const calls: string[] = [];
  receiver.on('request', (r) => {
    if (r.url().includes('/api/')) calls.push(r.url());
  });
  await receiver.goto(`/r/${'A'.repeat(22)}#${'B'.repeat(22)}`);
  await expect(receiver.getByRole('heading', { level: 1 })).toBeVisible();
  expect(new URL(receiver.url()).hash).toBe('');
  expect(calls).toEqual([]);
});

for (const size of SIZES.filter((s) => s.name !== 'narrow')) {
  for (const p of PAGES) {
    test.describe(`owner baselines ${size.name}`, () => {
      test.skip(
        ({ browserName }) => process.platform !== 'darwin' || !['chromium', 'firefox'].includes(browserName),
        'baselines: darwin chromium/firefox only',
      );
      test(p.id, async ({ receiver }) => {
        await receiver.emulateMedia({ reducedMotion: 'reduce' });
        await receiver.setViewportSize({ width: size.width, height: size.height });
        await receiver.goto(p.path);
        await expect(receiver.getByRole('heading', { level: 1, name: p.heading })).toBeVisible();
        await receiver.evaluate(() => document.fonts.ready);
        await expect(receiver).toHaveScreenshot(`owner-${p.id}-${size.name}.png`, {
          animations: 'disabled',
          maxDiffPixelRatio: 0.002,
        });
      });
    });
  }
}
