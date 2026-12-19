# Receiver sinks

Status: locked. A sink turns decrypted chunks into a file on the receiver's device. The engine calls the
`FileSink` interface (engine.md 2) with strictly increasing, contiguous offsets, one file at a time. Code lives
in `web/src/sinks/`. The only OPFS use is the `opfs-file` sink (section 1b, ADR-0010): one staged single file, removed after use.
No sink silently buffers a whole file in memory.

## 1. Choosing a sink

`web/src/sinks/select.ts`:

```ts
export type SinkKind = 'fsa-file' | 'fsa-dir' | 'opfs-file' | 'sw-stream' | 'sw-zip' | 'blob' | 'refuse';
export interface SinkCapabilities { fsa: boolean; opfs: boolean; swStream: boolean; inAppBrowser: boolean; ios: boolean }
export function detectCapabilities(): Promise<SinkCapabilities>;
export function chooseSink(c: SinkCapabilities, m: { fileCount: number; hasDirs: boolean; totalBytes: number; maxFileBytes: number }): { kind: SinkKind; reason?: string };
```

Rules, first match wins:

1. `inAppBrowser` → `refuse` (show "Open in your browser").
2. `fsa` and one file and no dirs → `fsa-file` (`showSaveFilePicker`).
3. `fsa` → `fsa-dir` (`showDirectoryPicker`). The receiver also sees a secondary "Download as .zip" button,
   which switches to `sw-zip` when `swStream`.
4. `opfs` and one file and no dirs and `maxFileBytes >= sink.opfsMinBytes` → `opfs-file`.
5. `swStream` and one file and no dirs → `sw-stream`.
6. `swStream` → `sw-zip`.
7. One file, no dirs, and `maxFileBytes <= blob cap` (`sink.blobMaxBytesIOS` on iOS, `sink.blobMaxBytesDesktop`
   elsewhere) → `blob`.
8. Otherwise `refuse` with reason `too_large_for_browser` ("Too large for this browser. Open the link on a
   computer.")

The sender is told the receiver's sink kind and any cap before data flows (it is implicit in `accept` vs
`decline`; the receiver UI explains). `detectCapabilities`:

- `fsa`: `'showSaveFilePicker' in window && 'showDirectoryPicker' in window` and not iOS/Android.
- `opfs`: `navigator.storage.getDirectory` and `Worker` exist, not an in-app browser, and the probe passes: a
  dedicated worker creates a randomly named OPFS file, writes 1 byte through a sync access handle, flushes, closes
  and removes it. The probe fails in private windows, which then use `sw-stream`. Before `accept`,
  `estimate().quota - usage` must be at least the file size plus `sink.opfsReserveBytes`, else the choice falls
  through to rule 5.
- `swStream`: `navigator.serviceWorker.controller !== null` after registration, and a round-trip ping to the
  worker succeeds within 1 s.
- `inAppBrowser`: feature tests first (no `serviceWorker`, downloads unsupported), then user-agent patterns for
  WhatsApp, Instagram, Facebook, Messenger, Line, Snapchat, TikTok, WeChat, Telegram, Twitter/X, LinkedIn and
  Android `; wv)` WebViews.
- `ios`: `/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)`.

## 1b. OPFS staging sink (`opfs-file`)

`web/src/sinks/opfs.ts` and `web/src/workers/opfs.worker.ts`. For one file on a browser without File System Access
(Safari). Chunks go to a file in the origin private file system through a `FileSystemSyncAccessHandle` owned by
a dedicated worker; when the transfer is complete the page hands the finished disk-backed `File` to the browser
with `URL.createObjectURL` and an anchor with `download`.

- The OPFS file is named `beam-` + b64u of 16 random bytes. The real name never enters OPFS; it stays in page
  memory and goes to `a.download`.
- `write(offset, data)`: contiguous from 0, else `SinkError('bad_offset')`. The page posts the buffer (transferred)
  and resolves when the worker answers, so back-pressure reaches the engine.
- `close()`: written bytes must equal the declared size (`SinkError('size_mismatch')`), then `flush()`, `close()`,
  `getFile()`. State is `staged`; the file is not yet saved.
- The download is started by a click on the "Save file" button shown after `close()` (a fresh user gesture; never
  automatic). The object URL is revoked and the OPFS file removed on Close, on `pagehide`, on abort and by the
  next-start sweep.
- `abort()` closes the handle and removes the file; idempotent.
- Orphan sweep: when the capability probe passes (page start of a receive) and before creating a staging file,
  remove every `beam-` entry that no tab holds. Each tab holds a Web Lock `beam-opfs:<name>` for as long as its
  file exists (taken before the file is created, released after the file is removed), and a sweep skips a name
  whose lock is held (`ifAvailable`), so one tab never deletes another tab's file; a crashed tab's lock is released
  by the browser, so its file becomes sweepable. Without `navigator.locks` the capability is off (`opfs` false).
  The probe's own file is named `beamprobe-…` so a sweep ignores it. A quota error on create sweeps once and
  retries once. Known limit: orphans left by a crash are removed only by the next receive on this device with the
  sink enabled.
- A finished file nobody adopted (the run ended between `close()` and the done screen) is removed when the run is
  torn down. `abort()` during an in-flight `close()` removes the finished file and fails the close.
- The sink's worker is terminated when the file is staged, aborted or failed. A worker that dies answers any
  pending request with `write_failed`.
- Object URLs made by Save file are revoked when the file is discarded, on the Close cleanup delay and on `pagehide`,
  never earlier.
- Errors: `QuotaExceededError` → `disk_full`; `NotAllowedError`/`SecurityError` → `permission`; any other →
  `write_failed`. The OPFS file is removed after every error.
- Read-back verification does not apply (section 6). The done screen uses the streamed-download wording.
- The sink is gated by `OPFS_SINK_ENABLED` (frontend.md 8). While it is `false`, the owner can enable it on one
  device by setting `localStorage['beam.opfs'] = '1'` (read once at capability detection, no URL parameter).
- Staged state shows two actions: "Save file" (stays enabled after a click, so a blocked or failed browser
  download can be retried) and "Discard" (removes the staged file at once). The page never removes the file
  because of a Save click alone: removal happens `OPFS_CLEANUP_DELAY_MS` after the Close action, on `pagehide`,
  on Discard, on abort or error, and at the next-start sweep. `beforeunload` stays armed while a staged file is
  unsaved or within that delay.

## 2. File System Access sinks

- The picker is called synchronously inside the Save button's click handler, before any `await`, because
  transient user activation expires after about 5 s. Nothing else may run first.
- `fsa-file`: `showSaveFilePicker({ suggestedName })` with the sanitised name.
- `fsa-dir`: `showDirectoryPicker({ mode: 'readwrite', id: 'beamapp-receive' })`. If the browser rejects the
  folder as sensitive (Downloads, Desktop, Documents roots in Chrome), show "Chrome can't save straight into
  this folder. Choose or create a folder inside it." and re-open the picker on the next click.
- One `FileSystemWritableFileStream` per file, opened with `createWritable()` (never `keepExistingData: true`,
  which copies the whole file into a `.crswap` first). Writes use `{ type: 'write', position, data }`.
- `close()` can take seconds on large files while Chrome scans them. The UI shows "Finalising…" for that file.
- **Never touch a file that already exists.** The chosen folder may already hold files with the same names.
  `FsaDirTarget.openFile` probes `getFileHandle(name)` without `create`; if the name exists it tries
  `<stem> (n)<.ext>` for n = 1, 2, … (extension = text from the last `.`, none when that `.` is the first
  character), probing each, and creates the first free name; more than 999 attempts → `SinkError('bad_path')`.
  Existing files are never opened for writing, truncated or removed, on success or on abort.
- `abort()` calls `writable.abort()` and then `removeEntry` only for an entry this sink created (directory
  target). A handle from `showSaveFilePicker` is only aborted: the writable writes into a swap file until
  `close()`, so the file the user chose keeps its previous content.
- Folders: create directories from the manifest (including empty ones) with `getDirectoryHandle(name, {create:true})`.
- Errors: `QuotaExceededError` → `SinkError('disk_full')`; `NotAllowedError` → `SinkError('permission')`;
  a `TypeError` on a name Chrome refuses (`.lnk`, `desktop.ini` and similar) → rename with a `_` prefix and
  retry once.

## 3. Service-worker stream sinks

`web/src/sw/sw.ts` (served at `/sw.js`, scope `/`) and `web/src/sinks/swstream.ts`.

Protocol between page and worker over a `MessageChannel`:

| Page to worker | Worker to page |
|---|---|
| `{t:'open', id, filename, size?}` (size only for single files) | `{t:'ready', id}` |
| `{t:'chunk', id, data}` (`data` is a transferred `ArrayBuffer`) | `{t:'credit', id, bytes}` when the stream pulls |
| `{t:'end', id}` | `{t:'closed', id}` after the browser finished reading |
| `{t:'error', id}` | `{t:'cancelled', id}` if the user cancelled the download |
| `{t:'ping', id}` every `sink.swKeepAliveMs` (production posts it on the global channel: only global-scope events keep a worker alive) | `{t:'pong', id}` on the stream's port while the worker holds `id`; otherwise `{t:'refused', id}` on the channel the ping came in on |

- The page opens a hidden iframe or navigates an anchor with `download` to `/_stream/<id>`, `id` = b64u of 16
  random bytes, single use.
- The worker answers with a `ReadableStream` with `highWaterMark: sink.swHighWaterBytes` (pull-based). The
  page only sends chunks it has credit for, which back-pressures the engine through `FileSink.write`.
- Response headers, fixed, never derived from the sender's file type:

```
Content-Type: application/octet-stream
Content-Disposition: attachment; filename*=UTF-8''<percent-encoded sanitised name>
X-Content-Type-Options: nosniff
Content-Security-Policy: sandbox; default-src 'none'
Cache-Control: no-store
Content-Length: <size>        (single files only)
```

- Liveness: a worker that died mid-download took the stream with it and cannot answer, which otherwise looks
  like a paused download (writers would wait for credit forever). When `SW_MISSED_PONGS` (2) pings in a row
  go unanswered, or `{t:'refused', id}` arrives on the stream's port, the page fails the sink: writes reject
  with `SinkError('write_failed')`. (Production pings go out on the global channel, where a refusal is not
  routed to the sink; there the missed pongs are what detect a dead worker.) A `{t:'ping'}` without `id` is the capability probe and gets `{t:'pong'}`.
- A second request for the same id gets `410`. Range requests get `416`. Unknown ids get `404`.
- On `{t:'error'}` the worker calls `controller.error()` so the browser marks the download failed instead of
  leaving a truncated file that looks complete.
- The worker never calls `skipWaiting()` while a stream is open. It answers `{t:'busy'}` queries from new
  versions; `clients.claim()` only on first install.
- If `navigator.serviceWorker.controller` is null (first visit before activation, hard reload, private mode
  without workers), the page reloads once after registration; if still null, `swStream` is false.

`sw-zip`: `client-zip`'s `downloadZip` fed by an async generator of `{ name, lastModified, input: ReadableStream }`
per manifest file, plus directory entries (names ending in `/`) for empty folders, then piped into the same
stream mechanism with filename `BeamApp <yyyy-mm-dd hh.mm>.zip`. Store only, no compression. When
`totalBytes > sink.zip64WarnBytes`, the save screen warns: "This archive is larger than 4 GB. If your Mac's
Archive Utility can't open it, use The Unarchiver or 7-Zip." and offers per-file downloads instead.

## 4. Blob sink

Last resort, single files at most the cap in `sink.blob*`. Chunks accumulate in an array of `Uint8Array`
parts; `close()` builds a `Blob` and clicks an anchor with `download`; the object URL is revoked after 60 s.
The cap is checked before `accept`, never discovered mid-transfer.

## 5. Name sanitiser (`web/src/engine/names.ts`)

Applied to every path from the manifest before any sink sees it.

1. Split on `/`. Reject (`SinkError('bad_path')`) an empty path, a leading `/`, an empty segment (`a//b`), any
   `..` or `.` segment, a segment containing `\`, a first segment like `C:`.
2. Per segment: NFC normalise; remove C0/C1 control characters, DEL (U+007F) and the bidi controls U+202A–U+202E and
   U+2066–U+2069; replace each of `< > : " | ? *` with `_`; strip trailing dots and spaces; if the
   remaining base name (before the first `.`) case-insensitively equals `CON PRN AUX NUL COM1–COM9 LPT1–LPT9`,
   prefix `_`; if empty, use `_`.
3. Truncate each segment to 255 UTF-8 bytes without splitting a code point, keeping the extension (the text
   after the last `.`) when it is at most 16 bytes.
4. Parent directory segments are shared case-insensitively: the first spelling seen wins and later paths reuse
   it. Only the last segment is deduped. `PathAllocator` dedupes per directory by the NFC + `toLocaleLowerCase('und')` form: the second `Report.pdf`
   becomes `Report (1).pdf`, the third `Report (2).pdf`. A file and a directory with the same folded name also
   collide. A suffixed candidate must itself be free: it is skipped when that folded name was already allocated
   in this transfer (for example a real `Report (1).pdf` in the manifest), and the next n is tried. The FSA
   directory sink additionally skips names that already exist on disk (section 2).
5. Full path (segments joined with `/`, measured in UTF-16 code units) longer than 260: truncate the deepest segment's base name further; if impossible,
   `SinkError('path_too_long')` and the file fails with a clear message.

A file whose path fails rule 1 or rule 4 (`bad_path`) or rule 5 (`path_too_long`) fails alone: the receiver
passes over it with `fileFailed{too_large_for_sink}` on the wire (the protocol has no other reason), reports
the real reason locally, and the rest of the transfer arrives. A directory whose path fails still rejects the
manifest.

Filenames are always rendered in the UI inside `<bdi>`.

## 6. Read-back verification (optional, FSA only)

When the receiver ticks "Verify after saving" (off by default; only offered on FSA sinks), the sender computes
a BLAKE3 digest per file with `hash-wasm` while reading and sends them in `done`. After `close()`, the receiver
re-reads each file through `getFile()` in 4 MiB slices, hashes it, and compares. The result is shown per file
as "Verified" or "Didn't match. Send it again." This is the only place the word "Verified" appears.

## 7. Contract additions (locked after the contract-test pass; file headers hold exact wording)

- `chooseSink`: rule 4 (`sw-stream`) also requires no dirs (one file plus dirs → `sw-zip`); rule 6 (`blob`) applies
  only to one file with no dirs; several files with neither FSA nor a service worker → `refuse` with
  `too_large_for_browser`. `reason` is `'in_app_browser' | 'too_large_for_browser'`. `detectCapabilities` takes
  injected `{ env, hasController, pingWorker, timeoutMs }`.
- Every sink rejects a non-contiguous offset with `SinkError('bad_offset')`.
- FSA: a second `TypeError` on the same name is `SinkError('bad_path')`; `SecurityError` maps to `permission`.
- Service worker: non-GET requests to `/_stream/*` get 405; a `busy` reply answers version checks; each stream has
  its own `MessagePort`, sent with `open`. Testable core in `sw/streams.ts`, thin shell in `sw/sw.ts`.
- Blob: `SinkError('size_mismatch')` if the bytes written differ from the declared size at `close()`.
- Zip: aborting any entry aborts the whole archive (`write_failed`); entry names join sanitised segments with `/`;
  directory entries end with `/`.
