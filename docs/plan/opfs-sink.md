# OPFS staging sink (proposal, awaiting owner approval)

Status: PROPOSED. It reverses ADR-0009 and sinks.md line 5 ("No sink ever stages a copy in OPFS"). Nothing here is
implemented. Protected-file changes are in a patch (section 12); the owner applies it.

## 1. Why, and what is not proven

Safari has no File System Access, so a large single file goes through `sw-stream` (a service-worker streamed
download). Known WebKit risk on that path: bug 256698 (4 GiB+ downloads fail when chunks arrive by `postMessage`)
and bug 286060 (service-worker downloads cut short, Jan 2025). Both need a re-check on bugzilla.

A 2.07 GB receive failed at 58% with "connection lost, relay also failed". That is a transport symptom. **The cause
is not proven to be the sink.** OPFS staging separates network from download: the transfer lands on disk first and
the browser downloads a finished file. It removes sink and service-worker risk. It does not fix a dropped
connection, but resume (engine.md) already covers that and OPFS makes a resumed receive simpler to reason about.
The owner decided to build it regardless of the 58% diagnosis.

## 2. Phase 0 evidence (spike in the scratchpad, Playwright WebKit 27.2 on this Mac)

| Check | Result |
|---|---|
| `getFileHandle` + `createSyncAccessHandle` in a dedicated worker | Works. 2 GiB written in 1 MiB chunks in 0.96 s |
| `flush`/`close`, `getFile()` returns a `File` | Works, `size` exact |
| `createObjectURL(file)` + `<a download>` of a 2 GiB OPFS File | Download byte count exact (2,147,483,648), 2.5 s |
| Memory while writing and downloading 2 GiB | Total WebKit RSS 432 MB before, 450 MB peak. The file is disk-backed, not copied into RAM |
| Non-persistent (private-like) context | `estimate().quota` = 1,000 MB and even an 8 MB sync write fails: `UnknownError ... (e.g. out of memory)` |
| Persistent context | quota ~20 GB on a 61 GB free disk; 512 MB write fine |

Limits of this evidence: Playwright WebKit is the Safari engine, not Safari. It cannot show the Safari download
manager, programmatic-download prompts, tab backgrounding, iOS, real Private Browsing or hash equality (only byte
count and deterministic content). All of these are manual rows (section 9). MDN: macOS 14 / iOS 17 give each origin
up to ~60% of disk in the Safari app. Not verified: Private Browsing in real Safari, sync-handle quota
preallocation (WebKit commits 2023).

## 3. Position in `chooseSink` (decision D1, D2)

New kind `opfs-file`, new capability `opfs: boolean`. Rules, first match wins:

1. `inAppBrowser` -> refuse
2. `fsa` + one file -> `fsa-file`; 3. `fsa` -> `fsa-dir` (unchanged)
4. **New:** `opfs` + one file, no dirs + `maxFileBytes >= sink.opfsMinBytes` -> `opfs-file`
5. `swStream` + one file -> `sw-stream`; 6. `swStream` -> `sw-zip`; 7. blob; 8. refuse (unchanged)

- Smaller files keep `sw-stream` (no regression, no double disk). Folders and several files keep `sw-zip`:
  staging a zip would need a second full copy and a zip writer; out of scope for v1 (D2).
- `opfs` is true only if all hold: `navigator.storage.getDirectory` exists, `Worker` exists, not an in-app
  browser, and a **probe** passes: the crypto/sink worker creates, writes 1 byte to, flushes, closes and removes a
  random-named OPFS file. The probe fails in Private windows (spike result), so Private falls back to `sw-stream`
  with no error and no new copy.
- Space check before `accept` (not mid-transfer): `estimate()` gives `quota - usage >= size + sink.opfsReserveBytes`.
  If not, fall back to `sw-stream` (still works, no staging). If neither can work, existing refuse/copy applies.
- Numbers for `spec/params.json` `sink`: `opfsMinBytes` = 134,217,728 (128 MiB), `opfsReserveBytes` = 268,435,456
  (256 MiB). Nothing hard-coded in TS.

## 4. Design: `web/src/sinks/opfs.ts` + `web/src/workers/opfs.worker.ts`

- A dedicated worker owns the `FileSystemSyncAccessHandle` (sync handles exist only in workers). The page-side
  `OpfsFileSink implements FileSink` posts `{t:'write', offset, data}` (transferred buffer) and waits for
  `{t:'wrote'}` before resolving, so engine back-pressure is preserved (same pattern as swstream credit). No second
  copy of the data in the page.
- Offset rule identical to `FileSink`: contiguous from 0, else `SinkError('bad_offset')`, checked page-side before
  posting and again in the worker. A write failure is final; the sink does not retry.
- `close()`: worker checks bytes written == declared size (`size_mismatch`, as BlobSink), `flush()`, `close()` the
  handle, replies; page then holds `file = await handle.getFile()`. State becomes `staged`.
- `abort()`: close the handle, `removeEntry(name)`. Idempotent. The worker is terminated afterwards.
- OPFS name: `beam-` + b64u of 16 random bytes. The real file name is never written to OPFS (no names in OPFS,
  logs or paths). The sanitised download name stays in page memory and goes only to `a.download`.
- Errors: `QuotaExceededError` -> `SinkError('disk_full')`; `NotAllowedError`/`SecurityError` -> `permission`;
  `UnknownError` and anything else -> `write_failed`. After any error the OPFS file is removed.
- Orphan sweep: at page start (before any receive) and before creating a new staging file, remove every OPFS entry
  with the `beam-` prefix that is not the active one. Covers crashes, tab kills and iOS reloads. Quota error on
  create also triggers one sweep and one retry.
- Cleanup on success: revoke the object URL and `removeEntry` after the user saved (section 5), on the Close
  button, on `pagehide` and on the next start sweep. Never delete while a download may still be reading it.

## 5. Download step (decision D3)

Staged file is complete only after the full transfer. Then the page needs the browser to save it:

- `URL.createObjectURL(file)` + anchor with `download = sanitised name` (spike: disk-backed, byte exact).
- Safari may block or prompt for a programmatic download that lacks a fresh user gesture, and the gesture from the
  Save click is long gone after minutes of transfer. So the done state shows a **"Save file" button**; its click
  runs the anchor click synchronously. No auto-download. (Contrast `sw-stream`, which starts at the Save click.)
- The existing Save click (review screen) now only means "start receiving"; no picker is needed for `opfs-file`.
- While the sink is finalising (`close()` flush) the screen shows `recv.receiving.finalising` ("Finalising…").
- `navGuard`: keep `beforeunload` armed from accept until the user has clicked Save **and** the download has been
  handed over (anchor click returned). A staged file is lost if the tab closes; the leftovers are swept on the next
  visit. `streamStarting()` (receiver.browser.ts) is not used for this sink.
- After the click: show the existing `recv.done.download.*` panel plus `recv.done.where.*`. Object URL revoked
  after `sink.objectUrlRevokeMs`-style delay: reuse `OBJECT_URL_REVOKE_MS`? **No**, 60 s is too short for a 4 GiB
  copy the browser may still read. Revoke on Close/`pagehide` only (D4).

## 6. Integrity

- Bytes written == bytes read: the engine already authenticates each chunk and position and the final-chunk flag
  (crypto.md); the sink adds offset contiguity and `written == size` at close.
- Read-back verification (sinks.md 6) is FSA-only and `VERIFY_AFTER_SAVING = false` (Q66/Q68: BLAKE3 is WebAssembly,
  CSP has no `wasm-unsafe-eval`). It does not apply and is not enabled. The done screen must not say "Verified" or
  "Checked after saving" for `opfs-file` (it is on the streamed-download path in product.md terms: the page cannot
  see the browser finish). Same copy as `sw-stream`.
- Unlike `sw-stream` the page does hold the whole file before the download, so a future cheap check (re-read OPFS
  file, compare byte count; hash only if the owner enables a pure-JS BLAKE3) becomes possible. Not in v1.

## 7. Disk use and the "not enough space" case

- Staging doubles disk use: file in OPFS plus the saved copy (macOS APFS may clone-share; iOS does not). Free disk
  must hold about 2x the file. Pre-check covers 1x (`opfsReserveBytes` headroom); the second copy can still fail in
  the browser's download manager (no page signal; user sees the browser's own error).
- Pre-accept shortfall -> silent fallback to `sw-stream` (section 3), no screen.
- Mid-transfer `QuotaExceededError` -> existing `disk_full` copy (copy.md errors table, "Nothing was saved. The
  unfinished one was removed ..."). It is accurate: the staged file is removed. No new copy for this case.
- Proposed new copy keys (patch to copy.md): `recv.staged.title` "Ready to save", `recv.staged.lead`
  "The file arrived intact and is waiting in this tab. Save it to keep it.", `recv.staged.cta` "Save file",
  `recv.staged.warn` "Keep this tab open until the download finishes." (D5).

## 8. Security and privacy

No file names or paths in OPFS names, logs or errors; random `beam-` names; cleanup paths in section 4; no new
dependency; no inline script, `style` attribute, eval or wasm; `Worker` is same-origin module (`worker-src 'self'`
already allows the crypto worker; the patch must confirm security.md 4 `worker-src`). OPFS is per-origin and not
readable by other sites. A staged plaintext file sits on disk until cleanup: this is a new exposure window
(previously plaintext reached disk only in the user's download). Mitigation: cleanup rules above plus release note
(security.md patch, D6).

## 9. Test plan

Unit (`vitest`, new files, in-memory fakes in `web/src/sinks/testing/opfsFake.ts`):
- `opfs.test.ts`: contiguous write, `bad_offset` (gap, overlap, repeat, backwards), `size_mismatch`, close then
  `getFile` size, abort removes the file, abort after close idempotent, `QuotaExceededError` -> `disk_full` and file
  removed, `NotAllowedError` -> `permission`, back-pressure (second write waits for `wrote`), no write after abort.
- `opfs.sweep.test.ts`: sweep removes only `beam-` entries except active; runs once at start; quota error triggers
  one sweep and one retry.
- `opfs.probe.test.ts`: probe true/false (no `getDirectory`, `createSyncAccessHandle` throws `UnknownError`).
- `select.opfs.test.ts`: rule order, threshold edge (`opfsMinBytes - 1`, `opfsMinBytes`), dirs/several files keep
  zip, Private (probe false) falls to `sw-stream`, no-space falls to `sw-stream`.
- `receiver.opfs.test.ts` (flow): Save-file button after staged, `beforeunload` armed until download handed over,
  copy keys from copy.md.
Property (`web/tests/property/opfs.prop.test.ts`, fast-check): any sequence of writes/aborts/closes against the
fake yields either exact bytes equal to the concatenation of accepted contiguous writes, or no file at all; never a
partial file left after abort or error.
Loopback: extend nothing existing; add `receiver.opfs.loopback.test.ts` with the real engine and the fake OPFS.
E2E (Chromium, Firefox): OPFS exists there, so a real transfer to `opfs-file` runs, with `PROJECT=webkit` skipping
transfers as in Q69. Add `web/e2e/receiver.opfs.spec.ts` forcing the kind via a `VITE_BEAM_TEST` capability
override, check SHA-256 and no CSP violation.

**Manual (release checklist, patch to testing.md):** real Safari macOS 17+, iOS 17+ iPhone: 2 GB and 4 GB; tab
backgrounded for 60 s mid-transfer; low disk (fill to < 1.5x file); Private window (expect silent `sw-stream`
fallback); kill tab at 50% then reopen (orphan swept, `estimate().usage` back to baseline); Safari download manager
shows the file and its SHA-256 equals the sender's; Activity Monitor memory stays flat; Close mid-download.

## 10. Task entries (in the patch to `docs/plan/tasks.json` and `tasks-baseline.json`)

| ID | Title | Deps | Tests | Owner |
|---|---|---|---|---|
| SINK-OPFS-SEL | Capability probe and `opfs-file` in `chooseSink` | SINK-SELECT | `select.opfs.test.ts`, `opfs.probe.test.ts` | no |
| SINK-OPFS | OPFS sink, worker, sweep | SINK-OPFS-SEL | `opfs.test.ts`, `opfs.sweep.test.ts`, `tests/property/opfs.prop.test.ts` | no |
| SCR-OPFS | Receiver flow, Save-file step, navGuard, copy | SINK-OPFS, SCR-RECEIVER | `receiver.opfs.test.ts`, `receiver.opfs.loopback.test.ts` | no |
| E2E-OPFS | Chromium/Firefox e2e | SCR-OPFS | `web/e2e/receiver.opfs.spec.ts` | no |
| OPFS-SAFARI | Manual Safari checklist run | E2E-OPFS | none | **yes** |

## 11. Risks and rollback

- Real Safari behaves differently from Playwright WebKit (download prompt, memory). Mitigation: manual run before
  enabling; feature flag `OPFS_SINK_ENABLED` (named const in `flows/receiver.browser.ts`, default `false` until the
  manual run passes; D7).
- Double disk use; leftovers after crashes (sweep); plaintext at rest (section 8).
- Rollback: set the flag false or remove rule 4; `chooseSink` then returns the previous kinds. No data migration.
- Does not fix a network-origin failure. Keep diagnosing the 58% case (needs the owner's Safari console log and
  `/var/log/beamapp/server.log`, which I cannot read: permission denied).

## 12. Decisions (owner delegated; adversarially reviewed 2026-11-11)

- **D1 threshold: keep 128 MiB.** Counter-case "OPFS for all single files": a Save click and doubled disk for a 5 MB
  file is worse than `sw-stream`, which has no known small-file bug. Counter-case "higher threshold": the reported
  WebKit failures are multi-GB, but 128 MiB costs little and widens the safe range. E2E needs a forced kind
  (`VITE_BEAM_TEST` override) because existing e2e files are below the threshold.
- **D2 single files only: keep.** Known gap: a multi-GB folder on Safari stays on `sw-zip` with the same WebKit
  risk. Follow-up, not v1: per-file staging with one Save button each. Recorded as an open question.
- **D3 explicit Save button: keep, with two changes.** Auto-download can be blocked silently after minutes of
  transfer, and then cleanup would destroy the only copy. Added: the button stays enabled after a click (retry);
  new `recv.staged.discard` so the user can free the space; the staged file is never removed by a Save click alone.
- **D4 revoke only on Close/`pagehide`: changed.** Revoking or deleting on Close can cut a browser copy that is
  still reading lazily. Now: remove `OPFS_CLEANUP_DELAY_MS` (10 min) after Close, on `pagehide`, Discard, abort,
  error, and next-start sweep. Manual row 6 measures whether the delay can shrink.
- **D5 copy: accepted, plus `recv.staged.discard` "Discard".** Wording uses existing tone; "intact" matches
  `recv.done.download.lead`.
- **D6 plaintext at rest: accepted.** The file ends up plaintext in Downloads anyway; OPFS is origin-private; a
  crash orphan lives until the next visit (Safari ITP also purges script-writable storage after 7 days idle). Known
  limit: if the user never returns, an orphan stays until then. Documented in security.md patch.
- **D7 default-off flag: keep, plus a localStorage opt-in.** A dead feature cannot be tested on the owner's Safari
  without a second deploy; `localStorage['beam.opfs']='1'` enables it on one device only (no URL parameter, nothing
  on the wire).

## 13. Applying the spec patch

Patch: `/private/tmp/claude-501/-Users-ashwinsathian-Documents-Personal-beamapp/e9c3f7dd-8bba-4620-b4ad-d2dee9dbfbd1/scratchpad/opfs-sink.patch`
(summary in `opfs-sink-summary.md` beside it). Exact commands are in the summary.
