// E2E-CORE scenario 10 (docs/testing.md 3): a protocol version mismatch tells the user to reload (copy.md 7,
// proto_mismatch: "BeamApp needs a reload" / "Reload"; testing.md's "Reload to update" predates the copy).
// The server's close code 4001 is simulated with page.routeWebSocket (the real server only sends it for a client
// older than protocol.minAcceptedVersion, which this build is not), so the screens and the Reload action are real
// and the server answer is a stand-in. (The sender side shares the same error mapping and screen catalog; a sender
// test would need a real slot that nobody closes, and the server allows 5 open slots per IP, Q69.) Also here: an expired link (the server's 410 slot_expired on /claim is
// simulated: a real slot lives 15 minutes). Both mocks are named in the test titles.
import { test, expect } from './fixtures';
import { failOnDialog, heading, WEBKIT_NO_ROUTE } from './helpers';

test.skip(({ browserName }) => browserName === 'webkit', WEBKIT_NO_ROUTE);

const SLOT = 'k3Jw9Qe2Vt7LmP0aXs4rYb';
const KEY = 'BwcHBwcHBwcHBwcHBwcHBw';

test('receiver: close code 4001 from the server (simulated) shows "BeamApp needs a reload"', async ({
  receiver,
}) => {
  const check = failOnDialog(receiver);
  await receiver.route('**/api/slots/*/claim', (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: '{"receiverToken":"AAAAAAAAAAAAAAAAAAAAAA"}',
    }),
  );
  await receiver.routeWebSocket(/\/ws/, (ws) => ws.close({ code: 4001, reason: 'proto_unsupported' }));
  await receiver.goto(`/r/${SLOT}#${KEY}`);
  await receiver.getByRole('button', { name: 'Receive' }).click();
  await expect(heading(receiver, 'BeamApp needs a reload')).toBeVisible();
  await expect(receiver.getByText('Needs a reload').first()).toBeVisible();
  const reload = receiver.getByRole('button', { name: 'Reload' });
  await expect(reload).toBeVisible();
  await reload.click(); // really reloads: the fragment is gone, so the link is incomplete
  await expect(heading(receiver, 'This link is incomplete')).toBeVisible();
  check();
});

test('expired link: a 410 slot_expired on /claim (simulated) shows "This link has expired"', async ({
  receiver,
}) => {
  await receiver.route('**/api/slots/*/claim', (r) =>
    r.fulfill({ status: 410, contentType: 'application/json', body: '{"error":"slot_expired"}' }),
  );
  await receiver.goto(`/r/${SLOT}#${KEY}`);
  await receiver.getByRole('button', { name: 'Receive' }).click();
  await expect(heading(receiver, 'This link has expired')).toBeVisible();
  await expect(receiver.getByText('Link expired').first()).toBeVisible();
});

// A real expiry cannot be reached in a test run: the slot TTL (15 minutes) is a spec value and
// the e2e server runs the same params. Left visible rather than faked; the server side is covered by the Go tests
// (server/internal/slots expiry) and the screens by the mocked test above. Q69.
test.fixme('expired link: a real slot is left unclaimed for its full TTL', () => {});
