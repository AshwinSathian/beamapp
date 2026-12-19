// SCR-RECEIVER: every receiver screen from the gallery (/?gallery&recv=<state>: axe, overflow, baselines), the
// receive link rules (nothing before Receive, fragment stripped, link_invalid, already used), and REAL sender to
// receiver transfers in two browser contexts against the real server: a small file, a multi-MB file and a folder
// through the service-worker sinks (byte-identical via SHA-256), a folder through the File System Access sink
// (Chromium, an OPFS directory stands in for the picker) with read-back verification, decline, cancel and text.
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { hashDownload, test, expect, type MadeFile } from './fixtures';
import { WEBKIT_NO_P2P } from './helpers';

const SIZES = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;

// copy.md 1: a non-breaking space sits between a number and its unit.
const nb = (s: string | RegExp) => (typeof s === 'string' ? s.replace(/(\d) (B|kB|MB|GB)\b/, '$1 $2') : s);
const heading = (p: Page, name: string | RegExp) => p.getByRole('heading', { level: 1, name: nb(name) });
async function settled(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)
            .length, // the far node's wait pulse loops by design
      ),
    )
    .toBe(0);
}
async function axe(page: Page) {
  const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
  expect(res.violations).toEqual([]);
}

// Playwright accepts dialogs by itself, which hid a "Leave site?" prompt on the download start (Q68): any dialog fails.
const dialogs = new WeakMap<Page, string[]>();
test.beforeEach(({ receiver }) => {
  const seen: string[] = [];
  dialogs.set(receiver, seen);
  receiver.on('dialog', (d) => {
    seen.push(`${d.type()}: ${d.message()}`);
    void d.dismiss().catch(() => undefined); // Stay: a download that needs the page to leave will not start
  });
});
test.afterEach(({ receiver }) => {
  expect(dialogs.get(receiver)).toEqual([]);
});

// ---- every receiver screen, from the gallery ----
const STATES = [
  { id: 'landing', h: 'Someone is sending you files' },
  { id: 'claiming', h: 'Someone is sending you files' },
  { id: 'connecting-keys', h: 'Waiting for the sender to allow you' },
  { id: 'waiting', h: 'Waiting for the sender to allow you' },
  { id: 'review', h: '3 files, 1.72 GB' },
  { id: 'review-file', h: '1 file, 1.71 GB' },
  { id: 'review-download', h: '3 files, 1.72 GB' },
  { id: 'review-verify', h: '3 files, 1.72 GB' },
  { id: 'review-blocked', h: '3 files, 1.72 GB' },
  { id: 'receiving', h: 'Receiving 3 files' },
  { id: 'receiving-relayed', h: 'Receiving 3 files' },
  { id: 'reconnecting', h: 'Receiving 3 files' },
  { id: 'done-folder', h: 'Saved' },
  { id: 'done-folder-checked', h: 'Saved' },
  { id: 'done-download', h: 'Handed to your browser' },
  { id: 'closed', h: 'You can close this tab' },
  { id: 'text', h: 'A note for you' },
  { id: 'declined', h: 'You declined' },
  { id: 'error-expired', h: 'This link has expired' },
  { id: 'error-disk', h: 'This device ran out of space' },
  { id: 'error-peer-left', h: 'The other device left' },
  { id: 'error-connect', h: 'Couldn’t connect the two devices' },
  { id: 'error-too-large', h: 'This is too big for this browser' },
  { id: 'link-invalid', h: 'This link is incomplete' },
  { id: 'in-app', h: 'Open this link in your browser' },
] as const;

for (const size of SIZES) {
  for (const st of STATES) {
    test.describe(`recv ${st.id} ${size.name}`, () => {
      test.beforeEach(async ({ receiver }) => {
        await receiver.emulateMedia({ reducedMotion: 'reduce' });
        await receiver.setViewportSize({ width: size.width, height: size.height });
        await receiver.goto(`/?gallery&recv=${st.id}`);
        await expect(heading(receiver, st.h)).toBeVisible();
        await receiver.evaluate(() => document.fonts.ready);
        await settled(receiver);
      });
      test('axe and no horizontal scroll', async ({ receiver }) => {
        await axe(receiver);
        expect(await receiver.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      });
      test('baseline', async ({ receiver, browserName }) => {
        test.skip(
          process.platform !== 'darwin' || !['chromium', 'firefox'].includes(browserName),
          'baselines: darwin chromium/firefox only',
        );
        await expect(receiver).toHaveScreenshot(`recv-${st.id}-${size.name}.png`, {
          animations: 'disabled',
          maxDiffPixelRatio: 0.002,
        });
      });
    });
  }
}

test('screens: the heading takes focus; the folder done lead never claims read-back without it', async ({
  receiver,
}) => {
  await receiver.goto('/?gallery&recv=done-folder');
  await expect(heading(receiver, 'Saved')).toBeFocused();
  await expect(receiver.getByText('Every byte matched what was sent.')).toBeVisible();
  // verification is off in production (Q66): the plain folder done screen never shows read-back words
  await expect(receiver.getByText(/Checked after saving|Verified/)).toHaveCount(0);
  await receiver.goto('/?gallery&recv=done-folder-checked');
  await expect(receiver.getByText('Checked after saving')).toBeVisible();
  await expect(receiver.getByText('Verified', { exact: true })).toHaveCount(3);
  await receiver.goto('/?gallery&recv=done-download');
  await expect(receiver.getByText(/Verified|Saved|Checked after saving/)).toHaveCount(0);
});

// One test per screen: leaving a review page raises the leave warning, which the dialog guard above would flag.
test('review: Verify is not offered (disabled, Q66); the folder choices and Decline', async ({
  receiver,
}) => {
  await receiver.goto('/?gallery&recv=review');
  await expect(receiver.getByRole('checkbox')).toHaveCount(0);
  await expect(receiver.getByRole('button', { name: 'Save to a folder' })).toBeVisible();
  await expect(receiver.getByRole('button', { name: 'Download as zip' })).toBeVisible();
  await expect(receiver.getByRole('button', { name: 'Decline' })).toBeVisible();
});

test('review: the Verify checkbox of the disabled feature is off by default', async ({ receiver }) => {
  await receiver.goto('/?gallery&recv=review-verify');
  await expect(receiver.getByRole('checkbox', { name: 'Verify after saving' })).not.toBeChecked();
});

test('review: a zip download offers no read-back', async ({ receiver }) => {
  await receiver.goto('/?gallery&recv=review-download');
  await expect(receiver.getByRole('checkbox')).toHaveCount(0); // no read-back without File System Access
  await expect(receiver.getByText('They’ll download as one zip through your browser.')).toBeVisible();
});

test('review: a blocked folder is announced as an alert', async ({ receiver }) => {
  await receiver.goto('/?gallery&recv=review-blocked');
  await expect(receiver.getByRole('alert').getByText('Choose a different folder')).toBeVisible(); // WCAG 4.1.3
});

test('closed: Close that cannot close the tab says so', async ({ receiver }) => {
  await receiver.addInitScript(() => {
    window.close = () => {}; // a real close would end the page: this is the tab that refuses
  });
  await receiver.goto('/?gallery&recv=done-download');
  await receiver.getByRole('button', { name: 'Close' }).click();
  await expect(heading(receiver, 'You can close this tab')).toBeVisible();
});

test('closed: an error screen shows the close stage with no "everything arrived" lead', async ({
  receiver,
}) => {
  await receiver.addInitScript(() => {
    window.close = () => {};
  });
  await receiver.goto('/?gallery&recv=error-disk');
  await receiver.getByRole('button', { name: 'Close' }).click();
  await expect(heading(receiver, 'You can close this tab')).toBeVisible();
  await expect(receiver.getByText('Everything arrived')).toHaveCount(0);
  await expect(receiver.getByRole('button')).toHaveCount(0);
  await receiver.goto('/?gallery&recv=closed-error');
  await expect(heading(receiver, 'You can close this tab')).toBeVisible();
  await expect(receiver.getByText('Everything arrived')).toHaveCount(0);
});

test('closed: with a failed file the close stage drops the lead; without one it keeps it', async ({
  receiver,
}) => {
  await receiver.goto('/?gallery&recv=closed-partial');
  await expect(heading(receiver, 'You can close this tab')).toBeVisible();
  await expect(receiver.getByText('Everything arrived')).toHaveCount(0);
  await receiver.goto('/?gallery&recv=closed');
  await expect(receiver.getByText('Everything arrived. Nothing else will happen here.')).toBeVisible();
});

test('cancel after a file was saved shows what arrived, not "You cancelled"; with nothing saved it says so', async ({
  receiver,
}) => {
  await receiver.goto('/?gallery&recv=cancel-partial');
  await expect(heading(receiver, 'Saved')).toBeVisible();
  await expect(receiver.getByText('1 of 3 files arrived.')).toBeVisible();
  await expect(receiver.getByText('You cancelled')).toHaveCount(0);
  await receiver.goto('/?gallery&recv=cancel-none');
  await expect(heading(receiver, 'You cancelled')).toBeVisible();
  await expect(receiver.getByText('Nothing was saved.', { exact: false })).toBeVisible();
});

test('connect_failed offers a single Close (the claim is used and the key is gone)', async ({ receiver }) => {
  await receiver.goto('/?gallery&recv=error-connect');
  await expect(receiver.getByRole('button')).toHaveText(['Close']);
  await expect(receiver.getByText('then ask the sender for a new link.', { exact: false })).toBeVisible();
  await expect(receiver.getByText('same link', { exact: false })).toHaveCount(0);
});

test('too_large_for_browser: the used link is not offered again; Close, and a new link is what helps', async ({
  receiver,
}) => {
  await receiver.goto('/?gallery&recv=error-too-large');
  await expect(receiver.getByRole('button')).toHaveText(['Close']);
  await expect(
    receiver.getByText('Ask the sender for a new link and open it on a computer', { exact: false }),
  ).toBeVisible();
});

test('the waiting screen announces the symbols politely', async ({ receiver }) => {
  await receiver.goto('/?gallery&recv=waiting');
  await expect(receiver.getByRole('status').filter({ hasText: 'Your five symbols' })).toBeAttached();
});

test('in-app browser: Copy link keeps the key; the address bar is restored', async ({ receiver }) => {
  await receiver
    .context()
    .grantPermissions(['clipboard-read', 'clipboard-write'])
    .catch(() => {});
  await receiver.goto('/?gallery&recv=in-app');
  await expect(receiver.getByRole('button', { name: 'Copy link' })).toBeVisible();
  await expect(receiver.getByText('Instagram can’t save files')).toBeVisible();
});

// ---- the receive link ----

const SLOT = 'k3Jw9Qe2Vt7LmP0aXs4rYb';
const KEY = 'BwcHBwcHBwcHBwcHBwcHBw'; // 16 bytes of 0x07

test('a receive link: nothing touches the network before Receive; the fragment leaves the address bar', async ({
  receiver,
}) => {
  const calls: string[] = [];
  receiver.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/')) calls.push(r.url());
  });
  await receiver.goto(`/r/${SLOT}#${KEY}`);
  await expect(heading(receiver, 'Someone is sending you files')).toBeFocused();
  await expect(receiver.getByText('127.0.0.1:8792')).toBeVisible();
  expect(new URL(receiver.url()).hash).toBe('');
  expect(await receiver.evaluate(() => history.length)).toBeLessThan(3);
  await receiver.waitForTimeout(500);
  expect(calls).toEqual([]);
  await settled(receiver);
  await axe(receiver);
  await receiver.getByRole('button', { name: 'Receive' }).click();
  await expect(heading(receiver, 'This link doesn’t work')).toBeVisible(); // the slot does not exist: slot_not_found
  await expect(receiver.getByText('Link problem')).toBeVisible();
  expect(calls.some((u) => u.endsWith('/claim'))).toBe(true);
});

test('a link without its key is link_invalid and claims nothing', async ({ receiver }) => {
  const calls: string[] = [];
  receiver.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/')) calls.push(r.url());
  });
  await receiver.goto(`/r/${SLOT}`);
  await expect(heading(receiver, 'This link is incomplete')).toBeFocused();
  expect(calls).toEqual([]);
});

test('in an in-app browser: the address bar gets its #key back, Copy link copies the full link, no network call', async ({
  browser,
  browserName,
}) => {
  const ctx = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 300.0.0',
  });
  // WebKit knows no clipboard permissions (an unknown one fails newPage); it allows the copy on a click.
  if (browserName !== 'webkit')
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  const p = await ctx.newPage();
  const calls: string[] = [];
  p.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/')) calls.push(r.url());
  });
  await p.goto(`/r/${SLOT}#${KEY}`);
  await expect(heading(p, 'Open this link in your browser')).toBeFocused();
  await expect(p.getByText('Instagram can’t save files')).toBeVisible();
  await expect.poll(() => new URL(p.url()).hash).toBe(`#${KEY}`);
  await p.getByRole('button', { name: 'Copy link' }).click();
  if (browserName === 'webkit') await expect(p.getByText('Link copied')).toBeVisible();
  else
    await expect
      .poll(async () => p.evaluate(() => navigator.clipboard.readText()).catch(() => ''))
      .toBe(`http://127.0.0.1:8792/r/${SLOT}#${KEY}`);
  expect(calls).toEqual([]);
  await ctx.close();
});

// ---- real transfers ----

/** The test runs in one browser; File System Access pickers cannot be driven, so the page gets stand-ins. */
async function noPickers(page: Page) {
  await page.addInitScript(() => {
    // @ts-expect-error removing a browser API for the test
    delete window.showSaveFilePicker;
    // @ts-expect-error removing a browser API for the test
    delete window.showDirectoryPicker;
  });
}
/** An OPFS directory stands in for the folder the user would pick (Chromium: createWritable works there). */
async function opfsPickers(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const fresh = async () => {
      const root = await navigator.storage.getDirectory();
      return root.getDirectoryHandle(`rx-${Date.now()}`, { create: true });
    };
    w.showDirectoryPicker = async () => {
      const d = await fresh();
      w.__rx = d;
      return d;
    };
    w.showSaveFilePicker = async (o: { suggestedName: string }) => {
      const d = await fresh();
      w.__rx = d;
      return d.getFileHandle(o.suggestedName, { create: true });
    };
  });
}
/** SHA-256 of every file under the stand-in directory, by relative path. */
function hashesOf(page: Page): Promise<Record<string, string>> {
  return page.evaluate(async () => {
    const out: Record<string, string> = {};
    const hex = (b: ArrayBuffer) =>
      [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
    async function walk(dir: FileSystemDirectoryHandle, prefix: string) {
      for await (const [name, h] of dir.entries() as AsyncIterable<[string, FileSystemHandle]>) {
        if (h.kind === 'directory') {
          out[`${prefix}${name}/`] = '';
          await walk(h as FileSystemDirectoryHandle, `${prefix}${name}/`);
        } else {
          const f = await (h as FileSystemFileHandle).getFile();
          out[`${prefix}${name}`] = hex(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()));
        }
      }
    }
    await walk((window as unknown as { __rx: FileSystemDirectoryHandle }).__rx, '');
    return out;
  });
}

async function createLink(sender: Page, paths: string[], folder?: string): Promise<string> {
  if (folder) await sender.locator('input[type=file][webkitdirectory]').setInputFiles(folder);
  else await sender.locator('input[type=file]:not([webkitdirectory])').setInputFiles(paths);
  await sender.getByRole('button', { name: 'Create link' }).click();
  await expect(heading(sender, 'Send this link to the other device')).toBeFocused();
  const link = (await sender.locator('.link').innerText()).trim();
  expect(link).toMatch(/\/r\/[\w-]{22}#[\w-]{22}$/);
  return link;
}

/** Receive, compare the five symbols on both screens, Allow. */
async function connect(sender: Page, receiver: Page, link: string) {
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

test.describe('sender to receiver, through the service-worker sink', () => {
  test.skip(({ browserName }) => browserName === 'webkit', WEBKIT_NO_P2P);
  test.beforeEach(async ({ receiver }) => {
    await noPickers(receiver);
  });

  test('a small file arrives byte for byte', async ({ sender, receiver, makeFile, workdir }) => {
    const f = await makeFile('notes.txt', 3000, 11);
    const link = await createLink(sender, [f.path]);
    await connect(sender, receiver, link);
    await expect(heading(receiver, '1 file, 3 kB')).toBeFocused();
    await expect(receiver.getByRole('listitem', { name: /^notes\.txt/ })).toBeVisible();
    await settled(receiver);
    await axe(receiver);
    const dl = receiver.waitForEvent('download');
    await receiver.getByRole('button', { name: 'Download' }).click();
    const d = await dl;
    expect(d.suggestedFilename()).toBe('notes.txt');
    expect(await hashDownload(d, workdir)).toBe(f.sha256);
    await expect(heading(receiver, 'Handed to your browser')).toBeVisible();
    await expect(heading(sender, 'Sent')).toBeVisible();
    await expect(sender.getByText(/^1 file, 3\skB, reached /)).toBeVisible();
    // never "Saved" or "Verified": the page cannot see the download finish
    await expect(receiver.getByText(/Verified|Saved/)).toHaveCount(0);
  });

  test('a multi-MB file arrives byte for byte, with progress on both sides', async ({
    sender,
    receiver,
    makeFile,
    workdir,
  }) => {
    const f = await makeFile('video.bin', 24 * 1024 * 1024 + 123, 12);
    const link = await createLink(sender, [f.path]);
    await connect(sender, receiver, link);
    const dl = receiver.waitForEvent('download');
    await receiver.getByRole('button', { name: 'Download' }).click();
    await expect(heading(receiver, 'Receiving 1 file')).toBeVisible();
    await expect(receiver.getByRole('progressbar', { name: 'Transfer progress' })).toBeVisible();
    const d = await dl;
    expect(await hashDownload(d, workdir)).toBe(f.sha256);
    await expect(heading(receiver, 'Handed to your browser')).toBeVisible({ timeout: 60_000 });
    await expect(heading(sender, 'Sent')).toBeVisible({ timeout: 60_000 });
  });

  test('a folder arrives as one zip with its structure and contents', async ({
    sender,
    receiver,
    makeFile,
    workdir,
  }) => {
    const files: MadeFile[] = [
      await makeFile('Trip/Alfama/a.jpg', 70_000, 21),
      await makeFile('Trip/b.bin', 2_500_000, 22),
      await makeFile('Trip/notes.txt', 40, 23),
    ];
    const link = await createLink(sender, [], join(workdir, 'src', 'Trip'));
    await connect(sender, receiver, link);
    await expect(heading(receiver, '3 files, 2.57 MB')).toBeVisible();
    await expect(receiver.getByText('They’ll download as one zip through your browser.')).toBeVisible();
    const dl = receiver.waitForEvent('download');
    await receiver.getByRole('button', { name: 'Download as zip' }).click();
    const d = await dl;
    expect(d.suggestedFilename()).toMatch(/^BeamApp \d{4}-\d\d-\d\d \d\d\.\d\d\.zip$/);
    const zip = join(workdir, 'dl', 'trip.zip');
    await d.saveAs(zip);
    const names = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .sort();
    expect(names).toEqual(['Trip/Alfama/a.jpg', 'Trip/b.bin', 'Trip/notes.txt']);
    for (const f of files) {
      const bytes = execFileSync('unzip', ['-p', zip, `Trip/${f.path.split('/Trip/')[1]}`], {
        maxBuffer: 16 * 1024 * 1024,
      });
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(f.sha256);
    }
    execFileSync('unzip', ['-tq', zip]);
    await expect(heading(receiver, 'Handed to your browser')).toBeVisible();
    await expect(receiver.getByText('Opening the zip')).toBeVisible();
    await expect(heading(sender, 'Sent')).toBeVisible();
  });

  test('Decline: the sender is told, nothing was saved', async ({ sender, receiver, makeFile }) => {
    const f = await makeFile('d.bin', 500, 31);
    const link = await createLink(sender, [f.path]);
    await connect(sender, receiver, link);
    await expect(heading(receiver, '1 file, 500 B')).toBeVisible();
    await receiver.getByRole('button', { name: 'Decline' }).click();
    await expect(heading(receiver, 'You declined')).toBeFocused();
    // copy.md 7 cancelled_by_peer, sender: a decline says nothing was sent (owner-changes 5, audit U2).
    await expect(heading(sender, 'They declined')).toBeVisible();
    await expect(sender.getByText('Nothing was sent.', { exact: true })).toBeVisible();
    await expect(sender.getByText(/Finished files are saved/)).toHaveCount(0);
  });

  test('Cancel while waiting for the sender: the sender is told', async ({ sender, receiver, makeFile }) => {
    const f = await makeFile('c.bin', 500, 32);
    const link = await createLink(sender, [f.path]);
    await receiver.goto(link);
    await receiver.getByRole('button', { name: 'Receive' }).click();
    await expect(heading(receiver, 'Waiting for the sender to allow you')).toBeFocused();
    await expect(sender.getByRole('alertdialog')).toBeVisible();
    await receiver.getByRole('button', { name: 'Cancel' }).click();
    await expect(heading(receiver, 'You cancelled')).toBeVisible();
    // Nothing was sent yet, so the sender is not told that finished files are saved (copy.md 7 decline variant).
    await expect(heading(sender, 'They declined')).toBeVisible();
    await expect(sender.getByText('Nothing was sent.')).toBeVisible();
  });

  test('Deny: the receiver sees that the sender did not allow this device', async ({
    sender,
    receiver,
    makeFile,
  }) => {
    const f = await makeFile('n.bin', 500, 33);
    const link = await createLink(sender, [f.path]);
    await receiver.goto(link);
    await receiver.getByRole('button', { name: 'Receive' }).click();
    await sender.getByRole('alertdialog').getByRole('button', { name: 'Deny' }).click();
    await expect(heading(receiver, 'The sender didn’t allow this device')).toBeVisible();
    await expect(receiver.getByText('Not allowed')).toBeVisible();
  });

  test('text: the note arrives and can be copied', async ({ sender, receiver }) => {
    await receiver
      .context()
      .grantPermissions(['clipboard-read', 'clipboard-write'])
      .catch(() => {});
    await sender.getByRole('button', { name: 'Send text' }).click();
    await sender.getByLabel('Text to send').fill('Wi-Fi: Casa Alfama\nDoor code is 1708');
    await sender.getByRole('button', { name: 'Create link' }).click();
    const link = (await sender.locator('.link').innerText()).trim();
    await connect(sender, receiver, link);
    await expect(heading(receiver, 'A note for you')).toBeFocused();
    await expect(receiver.getByRole('region', { name: 'A note for you' })).toHaveText(
      'Wi-Fi: Casa Alfama\nDoor code is 1708',
    );
    await expect(heading(sender, 'Sent')).toBeVisible();
  });

  test('a link already opened by another device says so', async ({ sender, receiver, browser, makeFile }) => {
    const f = await makeFile('o.bin', 100, 34);
    const link = await createLink(sender, [f.path]);
    await receiver.goto(link);
    await receiver.getByRole('button', { name: 'Receive' }).click();
    await expect(heading(receiver, 'Waiting for the sender to allow you')).toBeVisible();
    const other = await browser.newContext();
    const p = await other.newPage();
    await p.goto(link);
    await p.getByRole('button', { name: 'Receive' }).click();
    await expect(heading(p, 'This link was already opened')).toBeVisible();
    await other.close();
  });
});

// The server allows 10 slots a minute per IP (params.json createPerMinPerIp) and the ten transfers above used them:
// give the bucket time to refill so the next spec file (sender.spec.ts) is not rate limited.
test.afterAll(async () => {
  await new Promise((r) => setTimeout(r, 20_000));
});

test.describe('sender to receiver, through File System Access (an OPFS folder stands in for the picker)', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'createWritable on OPFS is Chromium-only here');
  test.beforeEach(async ({ receiver }) => {
    await opfsPickers(receiver);
  });

  test('a folder lands with its structure, byte for byte; read-back verifies', async ({
    sender,
    receiver,
    makeFile,
    workdir,
  }) => {
    const a = await makeFile('Trip/Alfama/a.jpg', 70_000, 41);
    const b = await makeFile('Trip/b.bin', 3_000_000, 42);
    const link = await createLink(sender, [], join(workdir, 'src', 'Trip'));
    await connect(sender, receiver, link);
    await expect(heading(receiver, '2 files, 3.07 MB')).toBeVisible();
    // Verify needs WebAssembly: script-src allows 'wasm-unsafe-eval' (security.md 4, owner decision D7), so the
    // option is offered and the CSP fixture fails the test on any violation while hashing.
    await receiver.getByRole('checkbox', { name: 'Verify after saving' }).check();
    await receiver.getByRole('button', { name: 'Save to a folder' }).click();
    await expect(heading(receiver, 'Saved')).toBeVisible({ timeout: 30_000 });
    await expect(receiver.getByText('Every byte matched what was sent.')).toBeVisible();
    await expect(receiver.getByText('Checked after saving')).toBeVisible({ timeout: 30_000 });
    await expect(receiver.getByText('Verified', { exact: true })).toHaveCount(2);
    const h = await hashesOf(receiver);
    expect(h['Trip/Alfama/a.jpg']).toBe(a.sha256);
    expect(h['Trip/b.bin']).toBe(b.sha256);
    await expect(heading(sender, 'Sent')).toBeVisible();
  });

  test('one file: Save opens the file picker for its name', async ({ sender, receiver, makeFile }) => {
    const f = await makeFile('single.bin', 900_000, 43);
    const link = await createLink(sender, [f.path]);
    await connect(sender, receiver, link);
    await receiver.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(heading(receiver, 'Saved')).toBeVisible({ timeout: 30_000 });
    expect((await hashesOf(receiver))['single.bin']).toBe(f.sha256);
  });
});
