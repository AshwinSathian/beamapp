// UI-FILES gallery (/?gallery&files): axe, overflow, row semantics, windowing, picker and drop.
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures';

const SIZES = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'narrow', width: 320, height: 640 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;

for (const size of SIZES) {
  test(`files gallery ${size.name}: no axe violations, no horizontal scroll`, async ({ receiver }) => {
    await receiver.setViewportSize({ width: size.width, height: size.height });
    await receiver.goto('/?gallery&files');
    await expect(receiver.getByRole('heading', { name: 'Gallery: files' })).toBeVisible();
    const res = await new AxeBuilder({ page: receiver })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(res.violations).toEqual([]);
    expect(await receiver.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  });
}

test('rows: accessible name carries name, size and status; extension stays visible', async ({ receiver }) => {
  await receiver.setViewportSize({ width: 390, height: 844 });
  await receiver.goto('/?gallery&files');
  await expect(
    receiver.getByRole('listitem', { name: 'notes.txt, 1.2 kB, failed, Changed while sending' }),
  ).toBeVisible();
  await expect(
    receiver.getByRole('listitem', { name: 'Apartment contract signed.pdf, 2.4 MB, done' }),
  ).toBeVisible();
  const long = receiver.getByRole('listitem', { name: /^An extremely long file name/ });
  const stem = long.locator('.stem');
  expect(await stem.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true); // ellipsised
  await expect(long.locator('.ext')).toHaveText('.pdf');
  await long.scrollIntoViewIfNeeded();
  await expect(long.locator('.ext')).toBeInViewport({ ratio: 1 });
  const h = await long.evaluate((e) => e.getBoundingClientRect().height);
  expect(h).toBeGreaterThanOrEqual(56);
});

test('a 2,500 row list mounts 200 rows and follows the active row', async ({ receiver }) => {
  await receiver.goto('/?gallery&files');
  const big = receiver.getByRole('region', { name: 'Files' }).last();
  await expect(big.getByRole('listitem')).toHaveCount(200);
  await expect(big.getByText('and 2,300 more')).toBeVisible();
  await receiver.getByRole('button', { name: 'Active row 1,000' }).click();
  await expect(big.getByRole('listitem')).toHaveCount(200);
  await expect(big.getByText('980 earlier')).toBeVisible();
  await expect(big.getByRole('listitem', { name: /^file 1001\.dat/ })).toContainText('file 1001.dat');
  await receiver.getByRole('button', { name: 'Active last row' }).click();
  await expect(big.getByText(/more$/)).toHaveCount(0);
  await expect(big.getByRole('listitem').last()).toHaveAccessibleName(/^file 2500\.dat/);
});

test('picker: files and folder inputs report counts, never names', async ({ receiver }) => {
  await receiver.goto('/?gallery&files');
  await receiver.getByTestId('pick-files').setInputFiles([
    { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('a') },
    { name: 'b.txt', mimeType: 'text/plain', buffer: Buffer.from('b') },
  ]);
  await expect(receiver.getByTestId('pick-result')).toHaveText('Chosen 2 files, 0 in folders');
  // Both Choose buttons are real, keyboard-operable buttons.
  await receiver.getByRole('button', { name: 'Choose files' }).focus();
  await expect(receiver.getByRole('button', { name: 'Choose files' })).toBeFocused();
  await expect(receiver.getByRole('button', { name: 'Choose a folder' })).toBeVisible();
});

test('drop: window shows the over state, then entries are read before any await', async ({ receiver }) => {
  await receiver.setViewportSize({ width: 1440, height: 900 });
  await receiver.goto('/?gallery&files');
  const live = receiver.locator('#g-live-drop .drop');
  const dt = await receiver.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File(['x'], 'one.txt'));
    d.items.add(new File(['y'], 'two.txt'));
    return d;
  });
  const fire = (type: string) =>
    receiver.evaluate(
      ([t, d]) =>
        document.body.dispatchEvent(new DragEvent(t, { dataTransfer: d, bubbles: true, cancelable: true })),
      [type, dt] as const,
    );
  await fire('dragenter');
  await fire('dragover');
  const result = {
    over: await live.getAttribute('data-state'),
    title: (await live.locator('.title').textContent())?.trim(),
  };
  await fire('drop');
  expect(result.over).toBe('over');
  expect(result.title).toBe('Let go to add them'); // not colour alone
  await expect(receiver.getByTestId('drop-result')).toHaveText('Dropped 2 files, 0 empty folders');
  await expect(live).toHaveAttribute('data-state', 'idle');
});

test('reduced motion: the over disc does not rely on travel', async ({ receiver }) => {
  await receiver.emulateMedia({ reducedMotion: 'reduce' });
  await receiver.setViewportSize({ width: 1440, height: 900 });
  await receiver.goto('/?gallery&files');
  await expect(receiver.locator('.drop[data-state="over"] .title')).toHaveText('Let go to add them');
  await expect(receiver.locator('.drop[data-state="error"] .title')).toContainText('more than 100,000 items');
});

for (const size of SIZES.filter((s) => s.name !== 'narrow')) {
  test.describe(`files baselines ${size.name}`, () => {
    // Baselines exist only for darwin Chromium and Firefox (Q53).
    test.skip(
      ({ browserName }) => process.platform !== 'darwin' || !['chromium', 'firefox'].includes(browserName),
      'baselines: darwin chromium/firefox only',
    );
    test('files gallery', async ({ receiver }) => {
      await receiver.emulateMedia({ reducedMotion: 'reduce' });
      await receiver.setViewportSize({ width: size.width, height: size.height });
      await receiver.goto('/?gallery&files');
      await expect(receiver.getByRole('heading', { name: 'Gallery: files' })).toBeVisible();
      await receiver.evaluate(() => document.fonts.ready);
      // The 200-row window has its own tests; keep the baseline readable.
      await receiver.evaluate(() => document.querySelector('#g-big')?.remove());
      await expect(receiver).toHaveScreenshot(`files-${size.name}.png`, {
        fullPage: true,
        animations: 'disabled',
        maxDiffPixelRatio: 0.002,
      });
    });
  });
}
