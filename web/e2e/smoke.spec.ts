// Harness smoke test: the server serves the app with zero CSP violations. Runs once SRV-MAIN is done
// (make e2e skips the suite before that).
import { test, expect } from './fixtures';

test('health endpoint and app shell load without CSP violations', async ({ receiver, csp }) => {
  const res = await receiver.request.get('/healthz');
  expect(res.status()).toBe(200);
  await receiver.goto('/');
  await expect(receiver.locator('#app')).not.toBeEmpty();
  expect(csp.filter((v) => v.disposition === 'enforce')).toEqual([]);
});
