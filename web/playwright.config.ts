import { defineConfig, devices } from '@playwright/test';

// E2E: two isolated contexts (sender, receiver) against the real Go server serving the built app.
// Loopback WebRTC needs mDNS obfuscation off (docs/testing.md 3).
const PORT = 8792;

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false, // one server, shared rate limits
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    acceptDownloads: true,
  },
  webServer: {
    // Test build (VITE_BEAM_TEST=1: gallery at /?gallery and window.__beamTest hooks), then the server in dev mode.
    command: `npm run build:test && cd .. && go run ./server/cmd/beamapp serve -config testdata/e2e/config.json`,
    url: `http://127.0.0.1:${PORT}/healthz`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--use-fake-ui-for-media-stream'],
        },
      },
    },
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        launchOptions: {
          firefoxUserPrefs: {
            'media.peerconnection.ice.loopback': true,
            'media.peerconnection.ice.obfuscate_host_addresses': false,
          },
        },
      },
    },
    // WebKit runs on the Mac only (docs/testing.md 3): `npx playwright test --project=webkit`.
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'mobile-chrome', use: { ...devices['Pixel 7'] } },
  ],
});
