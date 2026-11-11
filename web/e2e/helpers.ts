// Shared helpers for the E2E-CORE specs (fixtures.ts is protected; this file only adds). Real sender-to-receiver
// transfers need slots, and the server limits them twice (Q69): 10 creations a minute per IP and, harder, at most
// slot.perIpMax (5) OPEN slots per IP; a slot whose sender just left stays open for a while. `createdLink` waits
// SLOT_PACE_MS before each slot and, when the sender shows "Too many tries", waits out the countdown and retries.
import AxeBuilder from '@axe-core/playwright';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expect, OWNER_PASSPHRASE, type CspViolation } from './fixtures';

/** testing.md 3: where Playwright's WebKit cannot open a data channel between two contexts, Safari is checked by hand. */
export const WEBKIT_NO_P2P =
  'Playwright WebKit cannot open a loopback data channel between two contexts (docs/testing.md 3, Q69); Safari is covered by the real-browser checklist';
/** WebKit sends page requests through the app's service worker, which Playwright's route/routeWebSocket cannot see. */
export const WEBKIT_NO_ROUTE =
  'Playwright route() does not intercept requests of a service-worker-controlled page in WebKit (Q69)';

export const SLOT_PACE_MS = 2_500;

// copy.md 1: a non-breaking space sits between a number and its unit.
const nb = (s: string | RegExp) => (typeof s === 'string' ? s.replace(/(\d) (B|kB|MB|GB)\b/, '$1 $2') : s);
export const heading = (p: Page, name: string | RegExp) =>
  p.getByRole('heading', { level: 1, name: nb(name) });

/** The test runs in one browser; File System Access pickers cannot be driven, so the service-worker sink is used. */
export async function noPickers(page: Page) {
  await page.addInitScript(() => {
    // @ts-expect-error removing a browser API for the test
    delete window.showSaveFilePicker;
    // @ts-expect-error removing a browser API for the test
    delete window.showDirectoryPicker;
  });
}

/** CSP violation collector for contexts a spec opens itself (the fixtures' own is not exported). */
export async function watchCsp(ctx: BrowserContext, sink: CspViolation[]) {
  await ctx.exposeBinding('__beamCsp', (_src, v: CspViolation) => {
    sink.push(v);
  });
  await ctx.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      // @ts-expect-error injected binding
      window.__beamCsp({
        page: location.pathname,
        directive: e.violatedDirective,
        blockedURI: e.blockedURI,
        disposition: e.disposition,
      });
    });
  });
}

/** An owner page on `baseURL` (a second server, or the shared one). */
export async function ownerPage(browser: Browser, baseURL: string, csp: CspViolation[]): Promise<Page> {
  const ctx = await browser.newContext({ baseURL, acceptDownloads: true });
  await watchCsp(ctx, csp);
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel(/passphrase/i).fill(OWNER_PASSPHRASE);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL('/');
  return page;
}

/** Pick, Create link, return the full link (with its #key). */
export async function createLink(sender: Page, paths: string[], folder?: string): Promise<string> {
  if (folder) await sender.locator('input[type=file][webkitdirectory]').setInputFiles(folder);
  else await sender.locator('input[type=file]:not([webkitdirectory])').setInputFiles(paths);
  return createdLink(sender);
}
const ownIps = new WeakSet<Page>();
/**
 * Gives this page its own client IP for the server's per-IP limits (Q69). The server trusts CF-Connecting-IP when the
 * connection is loopback (ratelimit.ClientIP, the cloudflared path), so the other specs' leaked slots and this
 * spec's own creations never share a bucket. Only HTTP /api calls are routed; WebSockets keep the real address.
 */
export async function ownIp(page: Page) {
  if (ownIps.has(page)) return;
  ownIps.add(page);
  const ip = `10.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}`;
  await page
    .context()
    .route('**/api/**', (r) => r.continue({ headers: { ...r.request().headers(), 'cf-connecting-ip': ip } }));
}

export async function createdLink(sender: Page): Promise<string> {
  await ownIp(sender);
  const shared = heading(sender, 'Send this link to the other device');
  for (let attempt = 0; ; attempt++) {
    await sender.waitForTimeout(SLOT_PACE_MS);
    await sender.getByRole('button', { name: 'Create link' }).click();
    await expect(shared.or(heading(sender, 'Too many tries'))).toBeVisible();
    if (await shared.isVisible()) break;
    expect(attempt, 'still rate limited after 3 waits').toBeLessThan(3);
    await sender.getByRole('button', { name: /^Try again/ }).click({ timeout: 75_000 }); // enabled after 60 s
  }
  await expect(shared).toBeFocused();
  const link = (await sender.locator('.link').innerText()).trim();
  expect(link).toMatch(/\/r\/[\w-]{22}#[\w-]{22}$/);
  return link;
}

/** Receive, compare the five symbols on both screens, Allow. */
export async function connect(sender: Page, receiver: Page, link: string) {
  await receiver.goto(link);
  await receiver.getByRole('button', { name: 'Receive' }).click();
  await expect(heading(receiver, 'Waiting for the sender to allow you')).toBeFocused();
  const names = receiver.locator('.sas li');
  await expect(names).toHaveCount(5);
  const mine = await names.allInnerTexts();
  const dlg = sender.getByRole('alertdialog');
  await expect(dlg).toBeVisible();
  expect(await dlg.locator('li').allInnerTexts()).toEqual(mine);
  await dlg.getByRole('button', { name: 'Allow' }).click();
}

/** Percent shown by the page's transfer progress bar (0 when there is none yet). */
export async function percent(p: Page): Promise<number> {
  const bar = p.getByRole('progressbar', { name: 'Transfer progress' });
  if ((await bar.count()) === 0) return 0;
  return Number((await bar.first().getAttribute('aria-valuenow')) ?? 0);
}

export async function axeClean(p: Page) {
  const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
  expect(r.violations).toEqual([]);
}

/** Playwright accepts dialogs by itself, which hid a "Leave site?" prompt once (Q68): any dialog fails the test. */
export function failOnDialog(...pages: Page[]): () => void {
  const seen: string[] = [];
  for (const p of pages)
    p.on('dialog', (d) => {
      seen.push(`${d.type()}: ${d.message()}`);
      void d.dismiss().catch(() => undefined);
    });
  return () => expect(seen, 'no dialog may open').toEqual([]);
}

/** Waits for every finite animation to end, so axe reads final colours (the far node's wait pulse loops by design). */
export async function settled(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
            .length,
      ),
    )
    .toBe(0);
}

/**
 * Gives the sender's slot back (Q69): a slot stays open until its sender says `bye` or it times out (15 min
 * unclaimed, 2 min idle), and the server allows 5 open slots per IP. Closing the other pages and signing out (which
 * cancels a running send and says bye) frees it at once, so a long spec run never meets "Too many tries".
 */
export async function release(sender: Page, ...others: Page[]) {
  for (const o of others) await o.close();
  const out = sender.getByRole('button', { name: 'Sign out' });
  await out.click();
  await expect(out).toHaveCount(0);
  await sender.waitForTimeout(500);
}
