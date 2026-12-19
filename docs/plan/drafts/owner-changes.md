# Changes that need the owner (protected files)

Each item below was blocked because the fix touches a file in `.claude/protected.json`, or contradicts one.
Each gives what to change and why. Nothing here has been applied. After applying, retag `contract-baseline`.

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
