// E2E-CORE scenario 8 and Review Focus 1 (docs/testing.md 3, implementation-plan.md): the channel is killed at
// about 30 %, the transfer resumes from the receiver's position, and the bytes are identical (SHA-256).
//
// HOW THE DROP IS MADE (honest limits): headless browsers cannot make loopback ICE fail or background a tab, so the
// test build exposes `window.__beamTest.rebuild()` (net/peer.ts, VITE_BEAM_TEST=1 only, absent from production
// builds). It runs the sender PeerLink's real rebuild path, the one ICE `failed` after a restart takes: a new
// RTCPeerConnection and data channel, the old one closed. The old channel's close, the resume handshake
// (open/position), the sinks and the progress screens are all the real thing; only the trigger is a stand-in.
// A tab backgrounded on iOS is emulated the same way: visibilityState/`visibilitychange` are driven by the test,
// the OS suspending the page is not (release checklist row 4 is the real check). A real network drop is M0 gate 5.
import { hashDownload, test, expect } from './fixtures';
import { connect, createLink, failOnDialog, heading, noPickers, release, WEBKIT_NO_P2P } from './helpers';

test.skip(({ browserName }) => browserName === 'webkit', WEBKIT_NO_P2P);

const pcCount = (p: import('@playwright/test').Page) =>
  p.evaluate(() => (window as unknown as { __pcs: number }).__pcs);

async function countPeerConnections(p: import('@playwright/test').Page) {
  // the sender page is already loaded: patch it in place (PeerLink reads the global when it is created)
  await p.evaluate(() => {
    const w = window as unknown as { __pcs: number; RTCPeerConnection: typeof RTCPeerConnection };
    w.__pcs = 0;
    const Orig = w.RTCPeerConnection;
    w.RTCPeerConnection = class extends Orig {
      constructor(c?: RTCConfiguration) {
        super(c);
        w.__pcs++;
      }
    };
  });
}

const pct = () => Number(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow') ?? 0);

test('the channel is killed at 30 %: the transfer resumes and the file is byte-identical', async ({
  sender,
  receiver,
  makeFile,
  workdir,
}) => {
  test.setTimeout(360_000); // may have to wait out "Too many tries" after leaky specs that ran before (Q69)
  const check = failOnDialog(receiver, sender);
  await noPickers(receiver);
  await countPeerConnections(sender);
  const f = await makeFile('big.bin', 160 * 1024 * 1024 + 77, 91);
  await connect(sender, receiver, await createLink(sender, [f.path]));
  const dl = receiver.waitForEvent('download');
  await receiver.getByRole('button', { name: 'Download' }).click();
  await sender.waitForFunction(() => {
    return Number(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow') ?? 0) >= 30;
  });
  expect(await pcCount(sender)).toBe(1);
  await sender.evaluate(() =>
    (window as unknown as { __beamTest: { rebuild(): Promise<void> } }).__beamTest.rebuild(),
  );
  expect(await sender.evaluate(pct)).toBeGreaterThanOrEqual(30); // never restarts from zero
  const d = await dl;
  expect(await hashDownload(d, workdir)).toBe(f.sha256);
  await expect(heading(receiver, 'Handed to your browser')).toBeVisible({ timeout: 90_000 });
  await expect(heading(sender, 'Sent')).toBeVisible({ timeout: 90_000 });
  expect(await pcCount(sender)).toBeGreaterThanOrEqual(2); // it really rebuilt
  check();
  await release(sender, receiver);
});

test('a tab hidden for 20 s mid-transfer (emulated), then shown: nothing lost or doubled', async ({
  sender,
  receiver,
  makeFile,
  workdir,
}) => {
  test.setTimeout(360_000); // may have to wait out "Too many tries" after leaky specs that ran before (Q69)
  const check = failOnDialog(receiver, sender);
  await noPickers(receiver);
  const f = await makeFile('bg.bin', 96 * 1024 * 1024 + 5, 92);
  await connect(sender, receiver, await createLink(sender, [f.path]));
  const dl = receiver.waitForEvent('download');
  await receiver.getByRole('button', { name: 'Download' }).click();
  await sender.waitForFunction(() => {
    return Number(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow') ?? 0) >= 10;
  });
  const flip = (state: 'hidden' | 'visible') =>
    sender.evaluate((s) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => s === 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  await flip('hidden');
  await sender.waitForTimeout(20_000);
  await flip('visible');
  const d = await dl;
  expect(await hashDownload(d, workdir)).toBe(f.sha256);
  await expect(heading(sender, 'Sent')).toBeVisible({ timeout: 90_000 });
  await expect(heading(receiver, 'Handed to your browser')).toBeVisible();
  check();
  await release(sender, receiver);
});
