# Testing and quality gates

"Lossless" and "fast" are claims; this document says how each is proven. Every task in
`docs/plan/implementation-plan.md` names the tests it must turn green.

## 1. Layers

| Layer | Tool | Location | Runs in CI | Command |
|---|---|---|---|---|
| Params invariants | Go test | `spec/params_test.go` | yes | `make test-go` |
| Crypto and frame vectors | Vitest + JSON from `tools/vectors` | `web/src/engine/*.test.ts`, `testdata/vectors/` | yes | `make test-web` |
| Engine behaviour | Vitest | `web/src/engine/*.test.ts` | yes | `make test-web` |
| Engine invariants | Vitest + fast-check over the loopback harness | `web/tests/property/` | yes (bounded runs) | `make test-property` |
| Flow reducers | Vitest | `web/src/flows/*.test.ts` | yes | `make test-web` |
| Server packages | Go test with `-race`, fake clock, httptest | `server/internal/**/_test.go` | yes | `make test-go` |
| Fuzz | Go native fuzzing; fast-check for TS parsers | `server/internal/signal`, `web/src/engine` | short in CI, long locally | `make fuzz` |
| End to end | Playwright, two browser contexts, real Go server | `web/e2e/` | Chromium + Firefox on Linux; full matrix on the Mac runner | `make e2e` |
| Accessibility | axe-core in Playwright | `web/e2e/a11y.spec.ts` | yes | `make e2e` |
| CSP | Playwright listens for `securitypolicyviolation` | every e2e test via fixture | yes | `make e2e` |
| Bundle size | size-limit | `web/.size-limit.json` | yes | `make size` |
| Progress gate | `scripts/gate.py` over all Go and Vitest suites | — | yes | `make gate` |
| Performance | bench pages + scripts | `bench/` | manual, recorded per release | `make bench` |
| Real devices | checklist | `docs/release-checklist.md` | manual per release | |

## 2. Rules

- Test vectors are generated only by `tools/vectors` and committed. Never hand-edit `testdata/vectors/`.
  Regenerate with `make vectors` only when `crypto.md` or `protocol.md` changed in the same commit.
- Contract tests (vector tests and the tests written before implementation) are the specification. An
  implementer may add tests but must not weaken, skip or delete an existing assertion. If a test looks wrong,
  stop and raise it.
- No test sleeps on wall time. Use `FakeClock` (TS) or `clock.Fake` (Go). Where real socket IO forces a
  real-time wait (Go WebSocket tests), poll an observable condition with a deadline helper; never a bare sleep.
- `make gate` is the pass/fail signal while the plan is in progress: contract tests of unfinished tasks are
  expected to fail with "not implemented"; a done task must have all its owned tests passing, none skipped, and
  at least one pass. Protected files must match `.claude/contract-changes.json`, the record
  of deliberate contract changes (`scripts/contract.py`).
- Every bug fix lands with a test that failed before the fix.
- Property tests run 200 cases per property in CI (`FC_RUNS=200`) and 5,000 locally before a release
  (`make test-property FC_RUNS=5000`).

## 3. End-to-end harness

`web/e2e/fixtures.ts` provides:

- The server itself is started by Playwright's `webServer` (playwright.config.ts): `npm run build:test`, then
  `beamapp serve` with `testdata/e2e/config.json` (dev mode, 127.0.0.1:8792, TURN
  disabled). `make e2e` skips the suite until SRV-MAIN is done.
- `build:test` sets `VITE_BEAM_TEST=1`: the component gallery mounts at `/?gallery` and dev hooks are exposed as
  `window.__beamTest`. Production builds (`npm run build`) contain neither (checked: no gallery chunk in `dist`).
- `startServer(port)`: a second, independently controlled server (build, start, `restart()`, `stop()`) for the
  server-restart scenario.
- `sender` and `receiver`: two isolated browser contexts (separate storage); the sender starts on `/` (no sign-in, ADR-0013).
- `cspViolations`: collected per page; every test fails if any enforced CSP violation occurred.
- `makeFile(sizeBytes, seed)`: deterministic pseudo-random file on disk, plus its SHA-256.
- `downloads`: captures downloads from the receiver context and hashes them.

Browser flags for loopback WebRTC between two contexts on one machine:

- Chromium: `--disable-features=WebRtcHideLocalIpsWithMdns`, `--use-fake-ui-for-media-stream`.
- Firefox prefs: `media.peerconnection.ice.loopback: true`, `media.peerconnection.ice.obfuscate_host_addresses: false`.
- WebKit: run on the Mac runner only. If Playwright's WebKit cannot establish a data channel there, record it and
  rely on the Safari real-browser checklist for that row.

Core e2e scenarios (each asserts SHA-256 equality of every received file and zero CSP violations):

1. Single 5 MiB file, Chromium to Chromium, File System Access disabled (service-worker path).
2. Folder with nested and empty directories, case-colliding names and an RTL-override name.
3. Zero-byte file and a file of exactly 65,496 bytes.
4. Text send.
5. Receiver declines; sender denies.
6. Link reuse after claim shows "already used".
7. Opening a link without clicking Receive never calls `/claim`.
8. Kill the data channel at 50% (test hook), resume, hash matches.
9. Restart the server mid-transfer: transfer completes.
10. Protocol version mismatch shows "Reload to update".
11. axe: no serious or critical violations on every screen.

## 4. M0 spike gates

M0 is throwaway code in `bench/` that only measures. Results go in `docs/m0-results.md`. If a gate fails by
a wide margin, the budget or the design changes before M1 starts.

1. Chrome to Chrome on one LAN, 1 GiB: ≥ 300 Mbps on one data channel. Also measure two separate peer
   connections; striping returns only at ≥ 1.5x **and** if one connection is below 70% of the link.
2. Safari to Chrome and Firefox to Chrome: ≥ 150 Mbps, no channel close over 10 GiB.
3. Receiver heap ≤ 64 MiB with the sink throttled to 5 MB/s (the engine's window in isolation; the product
   budget of 150 MB covers the whole app including UI and sink buffers).
4. TURN fallback: block UDP on one side (pfctl or a guest network) and confirm the 2.5 s fallback connects via
   `turns:` on 443; measure time to first byte.
5. Chaos: drop the connection at 30%, 50%, 90%; resume; SHA-256 of a 5 GiB random file matches 20 of 20 on FSA
   and service-worker sinks.
6. Truncation: drop the last frame; receiver never reports done (20 of 20).
7. 0 B, 65,496 B and 4 GiB + 1 B files are bit-exact on Chrome FSA, Safari and Firefox service-worker sinks.
8. Change the source mid-send and while disconnected: the file fails cleanly.
9. iPhone (Simulator iOS 26.2 on this Mac, then a real iPhone) and an Android device: measure the Blob cap,
   Wake Lock behaviour, service-worker download of 2 GiB.
10. Cloudflare TURN: free allowance and price on the owner's account; whether credentials keep working past
    their TTL in a live allocation; revocation ends an active allocation.
11. Safari service-worker download of 5 GiB including interruption.
12. Zip64 above 4 GB opens in macOS Archive Utility (record the result; the warning copy depends on it).
13. A 65,536-byte message passes on Chrome, Safari and Firefox with and without `a=max-message-size` in SDP.
14. Svelte 5 output under `require-trusted-types-for 'script'`: count violations (decides SEC-TT).

## 5. Budgets checked per release

Connect p50/p95, LAN throughput vs iperf3, relayed throughput, receiver heap, initial JS gzip, long tasks during
transfer, zero hash mismatches. `bench/README.md` gives the exact procedure; results are appended to
`docs/perf-log.md` with date, devices, network and versions.

## 6. Manual: OPFS staging on Safari (OPFS-SAFARI)

Run on real Safari 17+ on macOS and on an iPhone with iOS 17+, with `OPFS_SINK_ENABLED` on. Record Safari version,
device, free disk, file size and result for each row in `docs/perf-log.md`.

1. 2 GB then 4 GB single file: the SHA-256 of the saved file equals the sender's; Activity Monitor (or Xcode
   memory gauge on iOS) stays flat during the transfer and the save.
2. Tab in background for 60 s mid-transfer: the transfer resumes or fails cleanly; no truncated file saved.
3. Low disk (free space below 1.5x the file): silent `sw-stream` fallback before accept, or `disk_full` copy mid-
   transfer; in both cases `estimate().usage` returns to baseline.
4. Private window: no error, `sw-stream` is used.
5. Close the tab at 50%, reopen the site: orphan removed (`usage` back to baseline).
6. Press Close while the browser is still copying a 4 GB file: the saved file is complete (decides whether
   `OPFS_CLEANUP_DELAY_MS` can shrink).
7. Click Save twice: two complete downloads, no error. Click Discard: `usage` back to baseline.
8. With the flag off and `localStorage['beam.opfs']` unset, the receive uses `sw-stream`.
