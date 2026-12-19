// SCR-SENDER: the sender journey against the real server (pick, review, share, text, cancel, an opened link whose
// handshake fails), and every sender screen from the gallery (/?gallery&send=<state>): axe, overflow, baselines.
// The full transfer needs the receiver screens (SCR-RECEIVER, E2E-CORE); the sender's wiring end to end with a
// real receiver worker is covered by src/flows/sender.loopback.test.ts.
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { join } from 'node:path';
import { test, expect } from './fixtures';
import { createdLink, release } from './helpers';

const SIZES = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;

// copy.md 1: a non-breaking space sits between a number and its unit.
const nb = (s: string | RegExp) =>
  typeof s === 'string' ? s.replace(/(\d) (B|kB|MB|GB)\b/, '$1\u00a0$2') : s;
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

test('files: pick, review, create link, share card, cancel back to the start', async ({
  sender,
  makeFile,
}) => {
  const a = await makeFile('notes.txt', 1200, 1);
  const b = await makeFile('photo.jpg', 40_000, 2);
  await expect(heading(sender, 'Send files straight to another device')).toBeFocused();
  await sender.locator('input[type=file]:not([webkitdirectory])').setInputFiles([a.path, b.path]);
  await expect(heading(sender, '2 files, 41.2 kB')).toBeFocused();
  await expect(sender.getByRole('listitem', { name: /^notes\.txt, 1\.2\skB/ })).toBeVisible();
  await settled(sender);
  await axe(sender);

  // Own client IP, paced, waits out a "Too many tries" from slots other specs left open (Q69 (3)).
  await createdLink(sender);
  const link = sender.locator('.link');
  await expect(link).toHaveText(/\/r\/[\w-]{22}#[\w-]{22}$/);
  await expect(sender.locator('.qr path')).toHaveCount(1);
  await expect(sender.getByText('Waiting for them')).toBeVisible();
  await expect(sender.getByText(/Stops working in \d\d:\d\d if no one opens it\./)).toBeVisible();
  // The link, with its key, is on this page only as text: never in the address bar or a request.
  expect(new URL(sender.url()).hash).toBe('');
  await settled(sender);
  await axe(sender);

  await sender
    .context()
    .grantPermissions(['clipboard-read', 'clipboard-write'])
    .catch(() => {});
  await sender.getByRole('button', { name: 'Copy link' }).click();
  await expect(sender.locator('.toast', { hasText: /Link copied|Press Ctrl\+C/ })).toBeVisible();

  await sender.getByRole('button', { name: 'Cancel' }).click();
  await expect(heading(sender, 'Send files straight to another device')).toBeVisible();
  await expect(sender.locator('.toast', { hasText: 'Stopped' })).toBeVisible();
  await expect(sender.getByText('No one yet')).toBeVisible();
  await release(sender);
});

test('folder keeps its structure; Add more and Clear work', async ({ sender, makeFile, workdir }) => {
  await makeFile('Photos/Alfama/a.jpg', 3000, 3);
  await makeFile('Photos/b.jpg', 2000, 4);
  await sender.locator('input[type=file][webkitdirectory]').setInputFiles(join(workdir, 'src', 'Photos'));
  await expect(heading(sender, '2 files, 5 kB')).toBeVisible();
  await expect(sender.getByRole('listitem', { name: /^a\.jpg/ }).getByText('Photos/Alfama')).toBeVisible();
  const c = await makeFile('c.txt', 10, 5);
  await sender.getByRole('button', { name: 'Add more' }).click({ trial: true });
  await sender.locator('input[type=file]:not([webkitdirectory])').setInputFiles([c.path]);
  await expect(heading(sender, '3 files, 5.01 kB')).toBeVisible();
  await sender.getByRole('button', { name: 'Clear' }).click();
  await expect(heading(sender, 'Send files straight to another device')).toBeVisible();
});

test('text: composer, byte limit, Create link', async ({ sender }) => {
  await sender.getByRole('button', { name: 'Send text' }).click();
  await expect(sender.getByLabel('Text to send')).toBeFocused();
  const create = sender.getByRole('button', { name: 'Create link' });
  await expect(create).toBeDisabled();
  await sender.getByLabel('Text to send').fill('x'.repeat(32_769));
  await expect(sender.getByText('That’s over 32 KB. Send it as a file instead.')).toBeVisible();
  await expect(create).toBeDisabled();
  await sender.getByLabel('Text to send').fill('Wi-Fi: Casa Alfama');
  await settled(sender);
  await axe(sender);
  await expect(create).toBeEnabled(); // creating the link is covered by the file journey (the server limits slots per minute)
  await sender.getByRole('button', { name: 'Send files instead' }).click();
  await expect(heading(sender, 'Send files straight to another device')).toBeVisible();
});

test('an opened link shows the far end; a handshake that does not verify stops with confirm_failed', async ({
  sender,
  receiver,
  makeFile,
}) => {
  const a = await makeFile('a.txt', 100, 6);
  await sender.locator('input[type=file]:not([webkitdirectory])').setInputFiles([a.path]);
  const link = await createdLink(sender);
  const slot = /\/r\/([\w-]{22})#/.exec(link)?.[1] ?? '';

  // A scripted "receiver": claims the slot, joins with a valid hello, then answers with a confirm tag that is wrong.
  await receiver.goto('/r/short');
  await receiver.evaluate(async (slotId) => {
    const b64u = (b: Uint8Array) =>
      btoa(String.fromCharCode(...b))
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replaceAll('=', '');
    const plain = (o: object) => b64u(new Uint8Array([0, ...new TextEncoder().encode(JSON.stringify(o))]));
    const { receiverToken } = (await (
      await fetch(`/api/slots/${slotId}/claim`, { method: 'POST' })
    ).json()) as {
      receiverToken: string;
    };
    const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const pk = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
    const ws = new WebSocket(`ws://${location.host}/ws`);
    (window as unknown as { __ws: WebSocket }).__ws = ws;
    ws.onopen = () => {
      ws.send(
        JSON.stringify({ t: 'join', slot: slotId, role: 'r', tok: receiverToken, proto: 1, build: 't' }),
      );
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as { t: string };
      if (m.t === 'joined')
        ws.send(
          JSON.stringify({ t: 'msg', d: plain({ type: 'hello', pk: b64u(pk), proto: 1, build: 't' }) }),
        );
    };
  }, slot);
  await expect(sender.getByRole('group', { name: 'Connection' }).getByText('Opened your link')).toBeVisible();
  await receiver.evaluate(() => {
    const ws = (window as unknown as { __ws: WebSocket }).__ws;
    const tag = btoa(String.fromCharCode(...new Uint8Array(32).fill(5))).replaceAll('=', '');
    const body = new TextEncoder().encode(JSON.stringify({ type: 'confirm', tag }));
    const d = btoa(String.fromCharCode(0, ...body))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '');
    ws.send(JSON.stringify({ t: 'msg', d }));
  });
  await expect(heading(sender, 'This connection can’t be trusted')).toBeFocused();
  await expect(sender.getByText('Not trusted')).toBeVisible();
  await sender.getByRole('button', { name: 'Start over' }).click();
  await expect(heading(sender, 'Send files straight to another device')).toBeVisible();
  // Leave no open slot behind for the next spec: the scripted receiver's socket, then the sender (leaving the page = bye).
  await receiver.evaluate(() => (window as unknown as { __ws: WebSocket }).__ws.close());
  await release(sender);
});

// ---- every sender screen, from the gallery ----
const STATES = [
  { id: 'home', h: 'Send files straight to another device' },
  { id: 'review', h: '3 files, 1.72 GB' },
  { id: 'sharing', h: 'Send this link to the other device' },
  { id: 'allow', h: 'Someone opened your link', dialog: true },
  { id: 'connecting', h: 'Connecting to Chrome on Android' },
  { id: 'sending', h: 'Sending to Chrome on Android' },
  { id: 'reconnecting', h: 'Sending to Chrome on Android' },
  { id: 'done', h: 'Sent' },
  { id: 'partial', h: '2 of 3 files sent' },
  { id: 'error', h: 'Couldn’t connect the two devices' },
] as const;

for (const size of SIZES) {
  for (const st of STATES) {
    test.describe(`send ${st.id} ${size.name}`, () => {
      test.beforeEach(async ({ receiver }) => {
        await receiver.emulateMedia({ reducedMotion: 'reduce' });
        await receiver.setViewportSize({ width: size.width, height: size.height });
        await receiver.goto(`/?gallery&send=${st.id}`);
        if ('dialog' in st) {
          await expect(receiver.getByRole('alertdialog')).toBeVisible();
          await expect
            .poll(() => receiver.getByRole('alertdialog').evaluate((e) => getComputedStyle(e).opacity))
            .toBe('1');
        } else {
          await expect(heading(receiver, st.h)).toBeVisible();
        }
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
        await expect(receiver).toHaveScreenshot(`send-${st.id}-${size.name}.png`, {
          animations: 'disabled',
          maxDiffPixelRatio: 0.002,
          mask: [receiver.locator('.expiry')],
        });
      });
    });
  }
}

test('sending: Cancel asks first; Keep sending closes it, the safe action has focus', async ({
  receiver,
}) => {
  await receiver.goto('/?gallery&send=sending');
  await receiver.getByRole('button', { name: 'Cancel' }).click();
  const dlg = receiver.getByRole('alertdialog', { name: 'Stop sending?' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Keep sending' })).toBeFocused();
  await receiver.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  await expect(receiver.getByRole('progressbar', { name: 'Transfer progress' })).toHaveAttribute(
    'aria-valuetext',
    /^64%, 1\.10 of 1\.72\sGB$/,
  );
});

test('reconnecting: banner, paused progress, no path tag', async ({ receiver }) => {
  await receiver.goto('/?gallery&send=reconnecting');
  await expect(receiver.getByText('Connection dropped. Keep both pages open.')).toBeVisible();
  await expect(receiver.getByRole('progressbar')).toHaveAttribute(
    'aria-valuetext',
    '64%, paused, reconnecting',
  );
  await expect(receiver.getByText('Direct')).toHaveCount(0);
  await expect(receiver.getByText('Reconnecting…')).toBeVisible();
});

test('partial: Send the skipped file starts a new send with that file only', async ({ receiver }) => {
  await receiver.goto('/?gallery&send=partial');
  await receiver.getByRole('button', { name: 'Send the skipped file' }).click();
  await expect(heading(receiver, '1 file, 1.71 GB')).toBeVisible();
});

test('error: Try again returns to the review with the same file', async ({ receiver }) => {
  await receiver.goto('/?gallery&send=error');
  await receiver.getByRole('button', { name: 'Try again' }).click();
  await expect(heading(receiver, '1 file, 1.71 GB')).toBeVisible();
});
