// FIX-STAT (audit E2): a file overwritten on disk while it is being sent, keeping its size (the hardest change to
// notice). New bytes land both in the part already sent and in the part not yet read, so no single version of the
// file matches what would arrive: the transfer must report the file as failed, never hand over a mix. Chromium and
// WebKit refuse the read; Firefox reads the new bytes and is caught by the content recheck (crypto.worker.ts).
import { open } from 'node:fs/promises';
import { test, expect } from './fixtures';
import { connect, createLink, failOnDialog, heading, noPickers, release, WEBKIT_NO_P2P } from './helpers';

test.skip(({ browserName }) => browserName === 'webkit', WEBKIT_NO_P2P);

test('a file overwritten mid-send is reported as failed, never handed over as a mix', async ({
  sender,
  receiver,
  makeFile,
}) => {
  test.setTimeout(360_000); // may have to wait out "Too many tries" after leaky specs that ran before (Q69)
  const check = failOnDialog(receiver, sender);
  await noPickers(receiver);
  const size = 160 * 1024 * 1024;
  const f = await makeFile('moving.bin', size, 93);
  await connect(sender, receiver, await createLink(sender, [f.path]));
  const dl = receiver.waitForEvent('download');
  await receiver.getByRole('button', { name: 'Download' }).click();
  await sender.waitForFunction(
    () => Number(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow') ?? 0) >= 5,
  );
  const fh = await open(f.path, 'r+');
  const junk = Buffer.alloc(1024 * 1024, 0xa5);
  await fh.write(junk, 0, junk.length, 0);
  await fh.write(junk, 0, junk.length, size - 2 * junk.length);
  await fh.close();

  await expect(heading(receiver, 'Handed to your browser')).toBeVisible({ timeout: 180_000 });
  await expect(receiver.getByRole('listitem', { name: /^moving\.bin, .*, failed, / })).toBeVisible();
  await expect(heading(sender, /./)).toBeVisible();
  void dl.catch(() => undefined); // the browser cancels the aborted download
  check();
  await release(sender, receiver);
});
