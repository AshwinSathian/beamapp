// Shared e2e fixtures (docs/testing.md 3). Infrastructure: complete, not a placeholder.
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

export const OWNER_PASSPHRASE = 'correct horse battery staple';

export interface MadeFile {
  path: string;
  name: string;
  size: number;
  sha256: string;
}

/** Deterministic pseudo-random bytes (xorshift32) so failures reproduce. */
function prng(size: number, seed: number): Buffer {
  const out = Buffer.allocUnsafe(size);
  let x = seed >>> 0 || 0x9e3779b9;
  for (let i = 0; i < size; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
}

export const sha256 = (b: Buffer | Uint8Array) => createHash('sha256').update(b).digest('hex');

export interface CspViolation {
  page: string;
  directive: string;
  blockedURI: string;
  disposition: string;
}

/** Collects securitypolicyviolation events from every page in a context. */
async function watchCsp(ctx: BrowserContext, sink: CspViolation[]) {
  await ctx.exposeBinding('__beamCsp', (_src, v: CspViolation) => {
    sink.push(v);
  });
  await ctx.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      // @ts-expect-error injected binding
      window.__beamCsp({
        page: location.pathname,
        directive: e.effectiveDirective,
        blockedURI: e.blockedURI,
        disposition: e.disposition,
      });
    });
  });
}

interface Fixtures {
  workdir: string;
  makeFile: (name: string, size: number, seed?: number) => Promise<MadeFile>;
  sender: Page;
  receiver: Page;
  csp: CspViolation[];
}

export const test = base.extend<Fixtures>({
  workdir: async ({}, use) => {
    await use(await mkdtemp(join(tmpdir(), 'beamapp-e2e-')));
  },
  makeFile: async ({ workdir }, use) => {
    await use(async (name, size, seed = 1) => {
      const data = prng(size, seed);
      const path = join(workdir, 'src', name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, data);
      return { path, name, size, sha256: sha256(data) };
    });
  },
  csp: async ({}, use) => {
    const violations: CspViolation[] = [];
    await use(violations);
    const enforced = violations.filter((v) => v.disposition === 'enforce');
    expect(enforced, `CSP violations: ${JSON.stringify(enforced)}`).toEqual([]);
  },
  sender: async ({ browser, csp }, use) => {
    const ctx = await browser.newContext({ acceptDownloads: true });
    await watchCsp(ctx, csp);
    const page = await ctx.newPage();
    await page.goto('/login');
    await page.getByLabel(/passphrase/i).fill(OWNER_PASSPHRASE);
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL('/');
    await use(page);
    await ctx.close();
  },
  receiver: async ({ browser, csp }, use) => {
    const ctx = await browser.newContext({ acceptDownloads: true });
    await watchCsp(ctx, csp);
    await use(await ctx.newPage());
    await ctx.close();
  },
});

/** Saves a Playwright download and returns its SHA-256. */
export async function hashDownload(
  dl: import('@playwright/test').Download,
  workdir: string,
): Promise<string> {
  const path = join(workdir, 'dl', `${randomBytes(6).toString('hex')}-${dl.suggestedFilename()}`);
  await mkdir(dirname(path), { recursive: true });
  await dl.saveAs(path);
  return sha256(await readFile(path));
}

export { expect };
