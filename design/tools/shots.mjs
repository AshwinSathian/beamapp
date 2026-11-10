#!/usr/bin/env node
// Screenshots every prototype screen at phone and desktop width into design/prototype/shots/.
// Run from the repo root: node design/tools/shots.mjs [screen-id ...]
// Uses the Playwright installed in web/node_modules and a throwaway static server on the repo root.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(join(process.cwd(), 'web/package.json'));
const { chromium } = require('@playwright/test');

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' };
const root = process.cwd();
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  try {
    const body = await readFile(join(root, path));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/design/prototype/index.html`;

const browser = await chromium.launch();
const ids = process.argv.slice(2);
const page0 = await browser.newPage();
await page0.goto(base);
const all = await page0.$$eval('template[data-title]', (ts) => ts.map((t) => t.id));
await page0.close();

// small = 320 px (WCAG 1.4.10 reflow check) for the screens with the widest content.
const SMALL = ['send-home', 'send-review', 'send-sharing', 'send-allow', 'send-sending', 'send-reconnecting', 'recv-landing', 'recv-waiting-allow', 'recv-review', 'recv-receiving', 'recv-error-disk', 'recv-in-app'];
const sizes = {
  phone: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  desktop: { width: 1440, height: 900, deviceScaleFactor: 1 },
  small: { width: 320, height: 640, isMobile: true, hasTouch: true, deviceScaleFactor: 2, only: SMALL },
};
// Shots show the settled state: entrance animations finish, and the infinite glint is frozen a third of the way
// along so the waiting state is visible in a still image.
const FREEZE = '.b-glint{animation:none!important;opacity:1!important;transform:translateX(calc(var(--track-w) * 0.3))!important}';
for (const [name, vp] of Object.entries(sizes)) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.isMobile ?? false, hasTouch: vp.hasTouch ?? false, deviceScaleFactor: vp.deviceScaleFactor, reducedMotion: 'no-preference' });
  const page = await ctx.newPage();
  for (const id of (ids.length ? ids : all).filter((x) => !vp.only || vp.only.includes(x))) {
    await page.goto(`${base}?s=${id}`);
    await page.addStyleTag({ content: FREEZE });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `design/prototype/shots/${id}.${name}.png`, fullPage: true, animations: 'disabled' });
  }
  await ctx.close();
}
await browser.close();
server.close();
console.log(`shots: ${(ids.length ? ids : all).length} screens at phone and desktop, plus ${SMALL.length} at 320px`);
