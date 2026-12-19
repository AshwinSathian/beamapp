# Changes that need the owner (protected files)

Each item below was blocked because the fix touches a file in `.claude/protected.json`, or contradicts one.
Each gives what to change and why.

**Status 2026-12-19: all applied on the owner's instruction** (tasks FIX-SW-LIVENESS, FIX-RELAY-LIMITS,
FIX-CSP-VERIFY, FIX-DECLINE-COPY, FIX-BADPATH-RX, FIX-UNSENDABLE-COPY, FIX-READFAIL-CHANGED, FIX-DONE-BATCH,
FIX-GATE, FIX-SAS-NAMES). Deviations from the proposals, each for a reason given in place:

- 2: over the message rate the close is `4008 rate_limited` (the existing rate-limit code the client already maps),
  not `1008`; the relay budget closes `1008 too_large`.
- 6, Chromium mapping: `transfer.test.ts` (a contract test) pins a rejected read mid-file as `unreadable`, and a
  read can also fail for real I/O reasons. The rule applied is evidence-based instead: a rejected read is
  `changed` when a `stat()` right after it shows a change (WebKit), else `unreadable`. Chromium keeps
  `unreadable` because its `File` never reports the new `lastModified`.
- 7: the reducer test was left as it is. `fileDone` events are batched every `FILE_DONE_BATCH_MS` (50 ms) in
  `receiver.deps.ts` and the reducer takes a batch with one copy (`filesDone`), which removes the quadratic cost
  without changing the state shape.
- 8: `contract-tests.txt` now lists every done task's test files.
- After a security review: the unattended-active window is its own parameter, `slot.unattendedActiveMs`
  (15 min), not `resumeTokenTtlMs`, because a slot close revokes TURN and a relayed transfer must outlive a
  tunnel outage; the message limiter allows bursts of twice the rate, because a client flushes its queued ICE
  candidates at once on `joined`; a `filesDone` batch that trails a directly dispatched cancel or error still
  counts its files.

Retag `contract-baseline` after review: `git tag -f contract-baseline`.

## 1. `docs/spec/sinks.md` 3: service-worker stall (audit S1)

Today a service worker that dies mid-download leaves the sink waiting for credit forever. The page cannot tell
a dead worker from a paused download, because `{t:'ping'}` → `{t:'pong'}` carries no stream id.

Proposed row for the message table: page sends `{t:'ping', id}` every `sink.swKeepAliveMs` while a stream is
open; the worker answers `{t:'pong', id}` if it holds that stream, else `{t:'refused', id}`. The page fails the
sink with `write_failed` on `refused`, or when two pings in a row get no answer. Code: `web/src/sinks/swstream.ts`
(pong is filtered out today by the id check), `web/src/sw/streams.ts`.

## 2. `docs/spec/server.md` 1 and `spec/params.json`: relay abuse and stuck slots (audit G1, G2)

- G1: after join, a connection may send unlimited messages, so two link holders can tunnel data through the Mac
  for 4 h (`security.md` T12). Proposed: `signal.maxMsgsPerSec` (e.g. 50) and `signal.maxBytesPerSlot` (e.g.
  4 MiB) in params; over either, close 1008. Code: `server/internal/signal/conn.go` read loop.
- G2: the transition table gives `active` no timer, so five tabs left open lock the owner out with
  `too_many_slots` until the 4 h cap. Proposed: an `active` slot with no socket on either side for
  `signalling.resumeTokenTtlMs` closes with reason `ttl`. Code: `server/internal/slots/slots.go` `expiry`.

## 3. `docs/spec/crypto.md` 10: nonce guard wording (done in code, FIX-NONCE-GUARD)

The spec says the guard runs in debug builds. Production builds now also check that each nonce sealed under a
key is greater than the last. Proposed sentence: "Production builds check that each nonce under a key is greater
than the last one (O(1) per key); debug builds also keep the exact per-key set."

## 4. CSP `'wasm-unsafe-eval'` so read-back verification can run (decision D7, audit S6)

`security.md` CSP line and `server/internal/web/web_test.go` (`TestCSPExact`): add `'wasm-unsafe-eval'` to
`script-src`. Then set `VERIFY_AFTER_SAVING = true` in `web/src/app/verify.ts` and run `make e2e`.

## 5. `docs/design/copy.md`: sender told files were saved after a decline (audit U2)

When the receiver declines, or its write fails, the sender sees "Finished files are saved on the receiving
device". A decline needs its own line, e.g. "They declined. Nothing was sent." Code: `web/src/ui/errors.ts`.

## 6. `docs/spec/sinks.md` 5 rule 5: one bad name kills the transfer (audit E3)

`splitAndSanitize` throws `bad_path` for a backslash or a `C:` first segment, and the receiver ends the whole
session. Proposed: such a file fails alone with `fileFailed(write_failed)`, the rest arrive. Code:
`web/src/engine/receiver.ts` around the `bad_path` rethrow.

Since FIX-NAMES-SEND the BeamApp sender never offers such a path: it sanitises names (`sendablePath`) and leaves
out entries the receiver's allocator would refuse (`refusedPaths`), so this now matters only for a peer that is
not this build. The receiver-side rule is still worth having. Two related copy gaps:

- A path the sender leaves out (over `maxPathBytes`/`maxDepth`, or a name clash with a folder) is shown as
  `files.unreadable` ("Couldn't be read"), though it was readable. Proposed key `files.unsendable`: "Name can't be
  sent as is. Rename it and add it again."
- A file that changed mid-send in Chromium arrives as `unreadable` (the browser refuses the read), not `changed`.
  `engine.md` 3 says a rejected read is `unreadable`; mapping a read error after earlier good reads of the same
  file to `changed` would match what happened. Spec change, owner's call.

## 7. `web/src/flows/receiver.test.ts`: `doneFiles` as an array (audit N7, remainder)

The reducer copies and scans `doneFiles` on each `fileDone`: O(n) per event, about 13 s of main-thread time
across a 100k-file receive. The rows and Done screen are fixed (FIX-ROWS). Making the reducer linear needs
`doneFiles` to become a count plus a set, which changes what the protected reducer tests assert.

## 8. Gate and process (audit P1, P2)

- `scripts/gate.py`: read the done set from a committed baseline as well as the plan, so unticking a task
  cannot hide its failures; fail when Vitest exits non-zero; stop `BEAMAPP_ALLOW_SPEC_EDIT=1` from silently
  skipping the protection check (print a warning at least).
- `Makefile` e2e target: do not exit 0 when SRV-MAIN is unticked.
- `.claude/contract-tests.txt`: add the test files of tasks finished after the baseline.

## 9. `docs/architecture.md` 4: signalling recovery wording (FIX-SIG-RECOVERY)

The text says signalling recovers by `rejoin` with the resume token within 120 s. After the client's rejoin
schedule is spent, the app now opens a fresh client with a full `join` (the server keeps each side's pending
frames). Worth one sentence in the spec.

Applied 2026-12-19: `docs/architecture.md` is not protected, so section 5 (failure modes) now says this, and
notes the Firefox re-read for a changed source file.

## 10. `design/prototype/proto.css` and `docs/design/`: code names break mid-word (audit U1)

The app matches the prototype exactly: `.c-sas__name` has `overflow-wrap: anywhere` in a column of at most 64 px
(52 px small), and `--b-fs-meta` (14 px) is "the floor for any word". 102 of the 256 names in
`spec/emoji-names.json` have 8 or more characters ("helicopter", "kick scooter"), so they break mid-word at
375 px, in the words people read aloud for the security check. The fix is a layout change, so it is the owner's:

- Proposed: keep the five tiles, and put the names in one line under them, in order, separated by a middle dot
  and wrapping only between names (`white-space: nowrap` per name). The accessible text stays the names in order.
- Alternative: let each name span the tile's width plus the gap and allow wrapping only at spaces
  (`overflow-wrap: normal`); this still overflows for the 12-character names at 320 px.

## 11. `docs/spec/frontend.md` explicit constants: one new named constant

`STALE_FILE_READS` (`web/src/workers/crypto.worker.ts`, FIX-STAT) is a browser check, not a number, but it
changes behaviour: on Firefox each multi-chunk file is read twice (once to send, once to recheck before its last
chunk). Worth listing with the other explicit constants, with its cost: for a very large file the final chunk
waits for a full re-read.

