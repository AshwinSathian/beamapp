// E2E-CORE scenario 2 (docs/testing.md 3): a folder with nested directories and an RTL-override name, and two
// names that collide case-insensitively, arrive as one zip (service-worker sink) with sanitised, de-duplicated
// names and byte-identical contents (SHA-256 of every entry).
// Not done here: an EMPTY directory. A <input webkitdirectory> never lists one (only a drag-and-drop entry does),
// so it is covered by the engine/manifest tests; see Q69.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { test, expect, type MadeFile } from './fixtures';
import {
  connect,
  createLink,
  createdLink,
  failOnDialog,
  heading,
  noPickers,
  release,
  WEBKIT_NO_P2P,
} from './helpers';

test.skip(({ browserName }) => browserName === 'webkit', WEBKIT_NO_P2P);

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const entries = (zip: string) =>
  execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).split('\n').filter(Boolean).sort();
const entry = (zip: string, name: string) =>
  execFileSync('unzip', ['-p', zip, name], { maxBuffer: 16 * 1024 * 1024 });

test.fixme('empty directory: only a drag entry can list one (Q69)', () => {});

test('nested folders and an RTL-override name: sanitised names, identical bytes', async ({
  sender,
  receiver,
  makeFile,
  workdir,
}) => {
  const check = failOnDialog(receiver);
  await noPickers(receiver);
  const files: [string, MadeFile][] = [];
  for (const [rel, size, seed] of [
    ['Trip/Alfama/a.jpg', 70_000, 51],
    ['Trip/Alfama/deep/er/still/b.bin', 3_000_000, 52],
    ['Trip/notes‮gpj.txt', 40, 53], // U+202E is stripped by the sanitiser (sinks.md 5)
    ['Trip/zero.bin', 0, 54],
  ] as const)
    files.push([rel, await makeFile(rel, size, seed)]);
  await connect(sender, receiver, await createLink(sender, [], join(workdir, 'src', 'Trip')));
  await expect(heading(receiver, '4 files, 3.07 MB')).toBeVisible();
  const dl = receiver.waitForEvent('download');
  await receiver.getByRole('button', { name: 'Download as zip' }).click();
  const zip = join(workdir, 'dl', 'trip.zip');
  await (await dl).saveAs(zip);
  expect(entries(zip)).toEqual([
    'Trip/Alfama/a.jpg',
    'Trip/Alfama/deep/er/still/b.bin',
    'Trip/notesgpj.txt',
    'Trip/zero.bin',
  ]);
  for (const [rel, f] of files) expect(sha(entry(zip, rel.replace('‮', '')))).toBe(f.sha256);
  execFileSync('unzip', ['-tq', zip]);
  await expect(heading(sender, 'Sent')).toBeVisible();
  check();
  await release(sender, receiver);
});

test('names that differ only by case are kept apart: the second gets (1)', async ({
  sender,
  receiver,
  workdir,
}) => {
  const check = failOnDialog(receiver);
  await noPickers(receiver);
  // buffers, not disk files: the Mac file system would fold the two names into one file
  const a = Buffer.from('first report');
  const b = Buffer.from('second report, different bytes');
  await sender.locator('input[type=file]:not([webkitdirectory])').setInputFiles([
    { name: 'Report.pdf', mimeType: 'application/pdf', buffer: a },
    { name: 'report.PDF', mimeType: 'application/pdf', buffer: b },
  ]);
  await connect(sender, receiver, await createdLink(sender));
  const dl = receiver.waitForEvent('download');
  await receiver.getByRole('button', { name: 'Download as zip' }).click();
  const zip = join(workdir, 'dl', 'reports.zip');
  await (await dl).saveAs(zip);
  const names = entries(zip);
  expect(names).toHaveLength(2);
  expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(2);
  expect(names).toContain('Report.pdf');
  expect(sha(entry(zip, 'Report.pdf'))).toBe(sha(a));
  const other = names.find((n) => n !== 'Report.pdf')!;
  expect(sha(entry(zip, other))).toBe(sha(b));
  check();
  await release(sender, receiver);
});
