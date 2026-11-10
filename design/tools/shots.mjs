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

const sizes = { phone: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, desktop: { width: 1440, height: 900, deviceScaleFactor: 1 } };
for (const [name, vp] of Object.entries(sizes)) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.isMobile ?? false, hasTouch: vp.hasTouch ?? false, deviceScaleFactor: vp.deviceScaleFactor, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  for (const id of ids.length ? ids : all) {
    await page.goto(`${base}?s=${id}`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `design/prototype/shots/${id}.${name}.png`, fullPage: true });
  }
  await ctx.close();
}
await browser.close();
server.close();
console.log(`shots: ${(ids.length ? ids : all).length} screens x 2 sizes`);
