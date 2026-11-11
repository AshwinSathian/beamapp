// E2E-CORE scenario 3 (docs/testing.md 3): a zero-byte file and a file of exactly 65,496 bytes (the largest
// plaintext chunk, params frame.chunkPlaintext) arrive bit-exact through the service-worker sink. Each is its own
// transfer so the single-file download path (no zip) is what is hashed.
import { P } from '../src/engine/params';
import { hashDownload, test, expect } from './fixtures';
import { connect, createLink, failOnDialog, heading, noPickers, release, WEBKIT_NO_P2P } from './helpers';

test.skip(({ browserName }) => browserName === 'webkit', WEBKIT_NO_P2P);

for (const [name, size, seed] of [
  ['empty.bin', 0, 41],
  ['chunk.bin', P.frame.chunkPlaintext, 42],
  ['chunk-plus-one.bin', P.frame.chunkPlaintext + 1, 43],
] as const) {
  test(`${size} bytes arrive bit-exact`, async ({ sender, receiver, makeFile, workdir }) => {
    const check = failOnDialog(receiver);
    await noPickers(receiver);
    const f = await makeFile(name, size, seed);
    await connect(sender, receiver, await createLink(sender, [f.path]));
    await expect(receiver.getByRole('listitem', { name: new RegExp(`^${name}`) })).toBeVisible();
    const dl = receiver.waitForEvent('download');
    await receiver.getByRole('button', { name: 'Download' }).click();
    const d = await dl;
    expect(d.suggestedFilename()).toBe(name);
    expect(await hashDownload(d, workdir)).toBe(f.sha256);
    await expect(heading(receiver, 'Handed to your browser')).toBeVisible();
    await expect(heading(sender, 'Sent')).toBeVisible();
    check();
    await release(sender, receiver);
  });
}
