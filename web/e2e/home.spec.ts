// Home for everyone (ADR-0013), not found, axe, CSP, baselines. Replaces the owner pages (SCR-OWNER).
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { connect, createLink, watchCsp } from './helpers';

const HOME = 'Send files straight to another device';

const SIZES = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'narrow', width: 320, height: 640 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;
const PAGES = [
  { id: 'home', path: '/', heading: HOME },
  { id: 'not-found', path: '/r/short', heading: 'Nothing here' },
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

// ADR-0013: anyone can send. A fresh context with no cookies lands on the sender home, makes no request until
// it creates a link, and its link reaches a receiver in another context.
test('a stranger opens the site and sends: no sign-in, no request before Create link', async ({
  receiver,
  browser,
  csp,
  makeFile,
}) => {
  const ctx = await browser.newContext({ acceptDownloads: true });
  await watchCsp(ctx, csp);
  const sender = await ctx.newPage();
  const calls: string[] = [];
  sender.on('request', (r) => {
    if (r.url().includes('/api/')) calls.push(new URL(r.url()).pathname);
  });
  await sender.goto('/');
  await expect(sender.getByRole('heading', { level: 1, name: HOME })).toBeFocused();
  await expect(sender.getByRole('button', { name: /sign (in|out)/i })).toHaveCount(0);
  expect(calls).toEqual([]);
  const f = await makeFile('open.txt', 4096, 7);
  const link = await createLink(sender, [f.path]);
  expect(calls).toContain('/api/slots');
  expect(calls.some((c) => /session|login|invites/.test(c))).toBe(false);
  await connect(sender, receiver, link);
  await expect(receiver.getByRole('button', { name: /^(Save|Download)$/ })).toBeVisible();
  await ctx.close();
});

// The removed owner pages and invite links are not app routes any more: the server answers 404.
test('old /login, /invites and /i/ links are 404', async ({ receiver }) => {
  for (const p of ['/login', '/invites', `/i/${'A'.repeat(22)}`]) {
    expect((await receiver.request.get(p)).status(), p).toBe(404);
  }
});

test.describe('without the service worker', () => {
  // WebKit: route() does not see requests from a page the service worker controls (Q69).
  test.use({ serviceWorkers: 'block' });
  test('a dead server shows the host_offline screen; Try again gets the link', async ({
    receiver,
    makeFile,
  }) => {
    await receiver.route('**/api/slots', (r) => r.abort());
    await receiver.goto('/');
    const f = await makeFile('offline.txt', 100, 3);
    await receiver.locator('input[type=file]:not([webkitdirectory])').setInputFiles([f.path]);
    await receiver.getByRole('button', { name: 'Create link' }).click();
    await expect(
      receiver.getByRole('heading', { level: 1, name: 'BeamApp can’t reach its server' }),
    ).toBeFocused();
    await receiver.unroute('**/api/slots');
    await receiver.getByRole('button', { name: 'Try again' }).click();
    await receiver.getByRole('button', { name: 'Create link' }).click();
    await expect(
      receiver.getByRole('heading', { level: 1, name: 'Send this link to the other device' }),
    ).toBeVisible();
  });
});

test('a receive link makes no request and the fragment leaves the URL', async ({ receiver }) => {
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
    test.describe(`home baselines ${size.name}`, () => {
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
        await expect(receiver).toHaveScreenshot(`home-${p.id}-${size.name}.png`, {
          animations: 'disabled',
          maxDiffPixelRatio: 0.002,
        });
      });
    });
  }
}
