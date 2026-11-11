// E2E-OPFS: the OPFS staging sink (sinks.md 1b) through two real browser contexts. The sink is off by default; the
// spec turns it on the way the owner does, with localStorage['beam.opfs'] = '1'. File System Access is removed so the
// receiver behaves like Safari. Chromium and Firefox have OPFS sync handles; Playwright WebKit cannot connect two
// contexts (Q69), so the real Safari run is the manual checklist (testing.md 6).
import { P } from '../src/engine/params';
import { hashDownload, test, expect } from './fixtures';
import { connect, createLink, failOnDialog, heading, noPickers, release, WEBKIT_NO_P2P } from './helpers';

test.skip(({ browserName }) => browserName === 'webkit', WEBKIT_NO_P2P);
test.setTimeout(300_000);

const opfsNames = (p: import('@playwright/test').Page) =>
  p.evaluate(async () => {
    const out: string[] = [];
    for await (const k of (await navigator.storage.getDirectory()).keys()) out.push(k as string);
    return out;
  });

test('a file above the threshold is staged in OPFS, then saved bit-exact on the Save file click', async ({
  sender,
  receiver,
  makeFile,
  workdir,
}) => {
  const check = failOnDialog(receiver);
  await noPickers(receiver);
  await receiver.addInitScript(() => {
    localStorage.setItem('beam.opfs', '1');
  });
  const f = await makeFile('staged.bin', P.sink.opfsMinBytes + 1_000_000, 51);
  await connect(sender, receiver, await createLink(sender, [f.path]));
  await expect(receiver.getByRole('listitem', { name: /^staged\.bin/ })).toBeVisible();
  // Review: one primary "Save" (no "Download"): the file is kept in the tab first.
  await expect(receiver.getByRole('button', { name: 'Download' })).toHaveCount(0);
  let downloads = 0;
  receiver.on('download', () => downloads++);
  await receiver.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(heading(receiver, 'Ready to save')).toBeVisible({ timeout: 240_000 });
  expect(downloads).toBe(0); // nothing is handed to the browser without a click
  expect((await opfsNames(receiver)).filter((n) => n.startsWith('beam-'))).toHaveLength(1);
  const dl = receiver.waitForEvent('download');
  await receiver.getByRole('button', { name: 'Save file' }).click();
  const d = await dl;
  expect(d.suggestedFilename()).toBe('staged.bin');
  expect(await hashDownload(d, workdir)).toBe(f.sha256);
  await expect(heading(sender, 'Sent')).toBeVisible();
  // Discard also tries window.close(), which succeeds on a script-opened page: look from a fresh page of the origin.
  const origin = new URL(receiver.url()).origin;
  await receiver.getByRole('button', { name: 'Discard' }).click();
  const probe = await receiver.context().newPage();
  await probe.goto(`${origin}/robots.txt`);
  await expect.poll(async () => (await opfsNames(probe)).filter((n) => n.startsWith('beam-'))).toEqual([]);
  await probe.close();
  check();
  await release(sender, receiver);
});

test('without the opt-in the same file uses the stream sink and OPFS stays empty', async ({
  sender,
  receiver,
  makeFile,
}) => {
  await noPickers(receiver);
  const f = await makeFile('plain.bin', P.sink.opfsMinBytes + 1_000_000, 52);
  await connect(sender, receiver, await createLink(sender, [f.path]));
  await expect(receiver.getByRole('button', { name: 'Download' })).toBeVisible();
  expect((await opfsNames(receiver)).filter((n) => n.startsWith('beam-'))).toEqual([]);
  await release(sender, receiver);
});
