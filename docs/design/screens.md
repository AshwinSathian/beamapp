# Screens

Status: locked. Every screen below exists in the prototype (`design/prototype/index.html?s=<id>`) with phone
(390×844) and desktop (1440×900) screenshots in `design/prototype/shots/<id>.{phone,desktop}.png`, and a 320×640
reflow set (`<id>.small.png`) for the twelve widest screens. Strings are
copy.md keys. Build each screen to match its screenshot; where this document and a screenshot disagree, this
document wins and the prototype gets fixed.

Every screen shares: Header, BeamLine (unless noted), `main` with the stage on the inline-start side and the
object column on the inline-end side at ≥ 960px (one column below). On every flow state change, focus moves to
the new `<h1>` and the stage parts rise once (motion.md 2).

**Composition at ≥ 960px.** The BeamLine is the spine at the top. Under it, `main` fills the remaining height
and centres its content vertically (`align-content: center`, 80px bottom padding so the pair sits slightly above
the optical centre); the stage and the object share one horizontal centre line (`align-items: center`). There
is no empty lower half on a 900px-tall screen.

**Screen-reader rules** (one announcement per change): focus moves to the `<h1>`, which has
`aria-describedby` pointing at its lead, so the heading and its sentence are read once. Nothing else announces
a state change: the BeamLine stage label is plain text, ErrorPanel has no `role="alert"`, and there are no live
regions for states. The only live regions are the progress announcer (every 10%) and the Toast container
(`role="status"`, always in the DOM, text swapped in).

## 1. Flow state → screen

| Flow (frontend.md 3) | State | Prototype id | User stage |
|---|---|---|---|
| sender | `pick` | `send-home`, `send-dragover`, `send-text` | (none: stage label hidden) |
| sender | `pick` with selection | `send-review` | (none) |
| sender | `creating` | `send-review` with Create link busy ("Creating…") | (none) |
| sender | `sharing` | `send-sharing` (+ `toast` after copy) | Waiting |
| sender | `handshaking` | `send-sharing` with the far end "Opened your link", node `present` | Waiting |
| sender | `allowPrompt` | `send-allow` | Waiting |
| sender | `connecting`, `offering` | `send-connecting` (offering = same screen, sub-text unchanged) | Connecting… |
| sender | `sending` | `send-sending` | Sending |
| sender | `done` | `send-done` | Done |
| sender | `partial` | `send-partial` | Done |
| sender | `failed` | error screen for its code, e.g. `send-error-connect` | stage per error |
| sender | `cancelled` | `send-home` with a toast "Stopped" | — |
| receiver | `landing` | `recv-landing` (or `recv-in-app`, `link_invalid` before anything) | (none) |
| receiver | `claiming` | `recv-landing` with Receive busy ("Opening…") | (none) |
| receiver | `handshaking`, `waitingAllow` | `recv-waiting-allow` (symbols appear once keys exist) | Waiting |
| receiver | `connecting` | `recv-waiting-allow` with stage "Connecting…" and the lead replaced by `send.connecting.lead` | Connecting… |
| receiver | `reviewing`, `choosingDestination` | `recv-review` | (none: the receiver must act, so no stage label) |
| receiver | `receiving` | `recv-receiving` | Receiving |
| receiver | `done` | `recv-done-folder` (File System Access) or `recv-done-download` (browser download) or `recv-text` (text only); after Close, `recv-closed` if the tab could not close | Done |
| sender, receiver | connection dropped, resuming | `send-reconnecting` (receiver mirrors it) | Reconnecting… |
| receiver | `declined` | notice layout with `recv.declined.*` | — |
| receiver | `failed` | error screen, e.g. `recv-error-expired`, `recv-error-disk` | stage per error |
| receiver | `cancelled` | `cancelled_by_peer` error screen if the sender cancelled; own cancel returns to `recv.declined.*` | — |
| owner | `/` signed out | `visitor-home` | — |
| owner | `/login` | `login` | — |
| owner | `/invites` (M2) | `invites` | — |
| any | unknown route | `not-found` | — |

## 2. Sender screens

### send-home (`/`, owner, `pick`)
- BeamLine: from "This device" / "Ready"; to "No one yet" / "Share a link to connect", node empty; track
  `rest`, no stage label.
- Stage: `send.home.title`, `send.home.lead`, actions Choose files (primary, file icon), Choose a folder
  (secondary, folder icon, hidden on iOS), Send text (ghost, text icon). iOS adds `send.home.iosNote` as meta.
- Object: DropZone idle (≥ 960px, fine pointer) with `send.drop.hint` (the screen's one dry touch). Phones show
  no object column, so no dry touch there.
- Focus order: skip link, wordmark, Invites, Sign out, Choose files, Choose a folder, Send text.

### send-dragover
Same as send-home while a drag is over the window: DropZone `over` with the item count. The drop is accepted
anywhere on the page.

### send-text (`pick`, text mode)
- Stage: `send.text.title`, `send.text.lead`, actions Create link (primary, disabled until text is entered or
  when over the limit), Send files instead (ghost).
- Object: TextComposer with live byte count. Focus goes to the textarea on entering this mode.

### send-review (`pick` with files)
- BeamLine from-state `beam.filesReady`.
- Stage: `send.review.title` (count and total), `send.review.lead`, Create link (primary), Add more
  (secondary), Clear (ghost).
- Object: FileList "Files" with the total; rows `idle`; paths shown as a second line for files inside folders.
- If the total is above the iPhone Blob cap, `send.review.blobCapNote` appears as meta under the lead.

### send-sharing (`sharing`, `handshaking`)
- BeamLine: to "Waiting for them" / "Link not opened yet", node empty, track `glint`, stage "Waiting".
  When the receiver claims: to-state "Opened your link", node `present`.
- Stage: `send.share.title`, `send.share.lead`, actions Copy link (primary), Share (secondary, only with
  `navigator.share`; on touch devices Share becomes primary and comes first, Copy link secondary), Cancel
  (ghost); expiry line with a live mm:ss countdown (`slot.waitingTtlMs`). The prototype's phone shots show the
  touch order.
- Calling the sender back: from `handshaking` until the prompt is answered, `document.title` is
  `doc.title.allow` ("Allow {device}? · BeamApp"); it returns to `doc.title.default` afterwards. On a phone, a
  `visibilitychange` to visible re-reads the flow state before the dialog opens, so the prompt never shows
  stale.
- Object: ShareCard (QR, scan line, full link).
- Copy shows the `toast.copied` toast.

### send-allow (`allowPrompt`)
- The sharing screen stays underneath (panel meta `beam.linkOpened`); BeamLine to = receiver's device label,
  node `present`.
- AllowPrompt dialog / sheet (components.md): title `send.allow.title`, device meta line, body, the five
  symbols with their names, hint. Allow → `connecting`; Deny → send `deny`, return to `send-review` with the
  files still selected and a toast "Denied. That link no longer works."

### send-connecting (`connecting`, `offering`)
- BeamLine: to-state "Allowed", glint, stage "Connecting…".
- Stage: `send.connecting.title`, `send.connecting.lead`; after 8 s the lead becomes
  `send.connecting.slow`. Cancel (ghost).
- Object: FileList with rows `queued`.

### send-sending (`sending`)
- BeamLine: own end state `beam.sentAmount` ("1.10 GB sent"), track `fill`, stage "Sending", PathTag. Phones:
  Banner `banner.keepOpen`.
- Stage: `send.sending.title` as `.t-title` (not `.t-stage`: during a transfer the live percent is the
  statement), live percent, Stats (Sent / Speed / Time left), Cancel (ghost → confirmation dialog
  `send.sending.cancelConfirm`).
- The progressbar's `aria-valuetext` is `progress.valuetext` ("64%, 1.10 of 1.72 GB").
- Object: FileList with `done`, one `active` row with its bar, `queued` rows; head meta `files.doneCount`.
- Nothing else moves. Updates once per animation frame.

### send-reconnecting (connection dropped, engine resuming)
- BeamLine: fill frozen where it stopped (no glint, no draw), far-end state `beam.reconnecting`, stage
  `stage.reconnecting` (quiet tone), PathTag hidden. Banner `banner.reconnecting` with the `alert` icon on every
  pointer type (`.c-banner--always`).
- Stage: as sending, but Speed and Time left show "—" and `aria-valuetext` is `progress.valuetextPaused`.
- Recovers in place to `send-sending`; after the 2-minute resume window, `peer_left`.
- The receiver's `recv-receiving` gets the same treatment.

### send-done (`done`)
- BeamLine track `done`, far node `beam` with one pulse, stage "Done", PathTag stays.
- Stage: `send.done.title`, `send.done.lead` (or `send.done.textLead`), `send.done.after` (`.t-small`, the
  screen's one dry touch), Send more (primary).
- Object: FileList, every row `done`.

### send-partial (`partial`)
- Same as done with `send.partial.title`, the matching lead, actions "Send the skipped file(s)" (primary,
  pre-selects the failed files for a new link) and Done (ghost). Failed rows show their reason.

### Sender errors
Error screens use the catalog in copy.md 7. Prototype example: `send-error-connect` (`connect_failed`):
BeamLine track `error`, far node `error`, stage "Not connected"; stage title/body/actions from the catalog;
object column ErrorPanel with the detail. Errors without a Detail use the notice layout.

## 3. Receiver screens

### recv-landing (`/r/<id>#key`, `landing`, `claiming`)
- No owner actions in the header. BeamLine: from "The sender" / "Waiting for you", to "This device" / device
  label, node empty, track `rest`.
- Stage: `recv.landing.title`, `recv.landing.lead`, `recv.landing.host` meta line (the host is the trust cue:
  no owner name is shown), Receive (primary, download icon; busy "Opening…").
- Object: Facts (works once: `link` icon; nothing stored online: `lock` icon; every byte checked: `check`).
- Nothing touches the network until Receive is pressed (link previewers must not claim the slot). The
  fragment is stripped from the address bar on load.

### recv-waiting-allow (`handshaking`, `waitingAllow`, `connecting`)
- BeamLine: from-state "Deciding", to node `present`, glint, stage "Waiting" (then "Connecting…").
- Stage: `recv.wait.title`, `recv.wait.lead`, CodeEmoji with visible names (shown once keys exist; before that
  the row is not rendered and the lead reads "Connecting to the sender…"), Cancel (ghost). After 60 s in
  `waitingAllow` the lead becomes `recv.wait.still`.
- Single column (no object).

### recv-review (`reviewing`, `choosingDestination`)
- BeamLine from-state "Ready to send", to node `present`, track `rest`, no stage label (the receiver must act).
- Stage: `recv.review.title`, lead and actions by sink (sinks.md 1):
  - File System Access, one file: lead `recv.review.leadFolder` minus the folder sentence → "Save" (primary,
    opens `showSaveFilePicker` directly in the click handler), Decline (ghost).
  - File System Access, several files or folders: `recv.review.leadFolder`, "Save to a folder" (primary,
    `showDirectoryPicker`), "Download as zip" (secondary), Decline (ghost).
  - Service-worker download: `recv.review.leadDownload` (single file or a few files) or `recv.review.leadZip`
    (several files on touch devices, forced zip), "Download" / "Download {n} files" or "Download as zip"
    (primary), Decline (ghost).
  - Over the browser's cap: `too_large_for_browser` error screen instead.
  - Zip over 4 GB: `recv.review.zipLarge` as meta under the actions.
- Object: FileList "Coming to you" with total size.

### recv-receiving (`receiving`)
- Mirror of send-sending with Received/Speed/Time left, `recv.receiving.title`, Banner on phones, PathTag.
- When the last chunk is written and `close()` is running: `recv.receiving.finalising` as `.c-percent__sub`
  directly under the percent (the only place it appears).

### recv-done-folder (`done`, File System Access)
- `recv.done.folder.title`, `recv.done.folder.lead`, optional positive badge "Checked after saving" (only when
  read-back verification ran and passed), Close (secondary).
- Close: call `window.close()`; if the page is still visible 150 ms later (browsers refuse to close tabs the
  user opened), replace the stage with `recv-closed` (`recv.closed.title`, `recv.closed.lead`, no actions,
  BeamLine stays done). Same rule for every receiver Close button.
- Object: FileList "Saved to {folder}" all `done`.

### recv-done-download (`done`, browser download)
- `recv.done.download.title`, `.lead` or `.zipLead` with the browser name, Close (secondary).
- Object: Facts "Where to look" (per browser) and, for zips, "Opening the zip".
- Never says "Saved" or "Verified": the page cannot see the download finish.

### recv-text (`done`, text only)
- `recv.text.title`, `recv.text.lead`; object TextMessage with Copy text (primary, toast "Text copied").

### Receiver errors
Prototype examples: `recv-error-expired` (`slot_expired`, notice layout, BeamLine error, no action),
`recv-error-disk` (`disk_full`, ErrorPanel detail), `recv-in-app` (`in_app_browser`, notice layout, Copy link +
Open in Chrome on Android, meta instruction). On `in_app_browser` and `webrtc_unavailable` the address bar is
restored to the full link with its `#key` and Copy link copies the full link (copy.md 7).

### Errors on the BeamLine (every ErrorCode)

The error node goes on the end that failed; the other end keeps its last good node. "Sender end" is always the
inline-start side. Track `error` keeps the fill where it stopped (`stage.stoppedAt` replaces the label when
progress > 0 and the code stops a transfer). Codes with no BeamLine use the notice layout without it.

| Code | Stage label | Error node | Sender-end state | Receiver-end state |
|---|---|---|---|---|
| `link_invalid` | `stage.linkProblem` | sender end | `beam.notFound` | device label |
| `slot_not_found` | `stage.linkProblem` | sender end | `beam.notFound` | device label |
| `slot_expired` | `stage.linkExpired` | sender end | `beam.linkExpired` | device label |
| `already_claimed` | `stage.linkProblem` | sender end | `beam.alreadyUsed` | device label |
| `sender_declined` | `stage.notAllowed` | receiver end | `beam.declined` | device label |
| `confirm_failed` | `stage.notTrusted` | the far end (from the viewer) | S: `beam.filesReady`; R: `beam.untrusted` | S: `beam.untrusted`; R: device label |
| `proto_mismatch` | `stage.reloadNeeded` | the end that is out of date (both if unknown) | `beam.outOfDate` or last state | `beam.outOfDate` or last state |
| `host_offline` | `stage.offline` | none (the server, not a device, failed): track `error`, both nodes keep their state | last state | last state; viewer end `beam.serverOffline` |
| `connect_failed` | `stage.notConnected` | the far end (from the viewer) | `beam.unreachable` (when far) | `beam.unreachable` (when far) |
| `connect_failed_relay_off` | `stage.notConnected` | the far end | as `connect_failed` | as `connect_failed` |
| `webrtc_unavailable` | `stage.blocked` | the viewer's end | viewer: `beam.blocked` | viewer: `beam.blocked` |
| `in_app_browser` | `stage.cantSave` | receiver end | `beam.waitingForYou` | `beam.cantSave` with `{app}` |
| `too_large_for_browser` | `stage.cantSave` | receiver end | `beam.readyToSend` | `beam.tooBig` |
| `disk_full`, `write_failed`, `permission_denied`, `folder_blocked` | `stage.stoppedAt` (or `stage.cantSave` before any byte) | receiver end | `beam.stopped` | `beam.cantSave` |
| `peer_left` | `stage.peerLeft` | the far end | far: `beam.left` | far: `beam.left` |
| `cancelled_by_peer` | `stage.cancelled` | the far end | far: `beam.cancelled` | far: `beam.cancelled` |
| `rate_limited` | `stage.tooManyTries` | none | last state | last state |
| `session_expired`, `login_failed` | no BeamLine | — | — | — |
| `unexpected` | `stage.broke` | the viewer's end | viewer: `beam.stopped` | viewer: `beam.stopped` |
| `file_changed`, `file_unreadable` | none (row reasons only) | — | — | — |

## 4. Owner and other screens

- `visitor-home`: notice layout, no BeamLine, `visitor.*`, "Owner sign in" as a text link.
- `login`: notice layout, no BeamLine, title `login.title`, LoginForm in a panel under the title (max 480px).
  The prototype shows the error state; the default has no error line.
- `invites` (M2): notice layout, title, lead, New invite (primary), InviteList panel. The header's Invites
  link exists only from M2; M1 owner headers show Sign out alone.
- `not-found`: notice layout, `notFound.*`.

## 5. States every screen must handle

- **Long names**: file names keep their extension and ellipsise the stem ("Apartment contract si….pdf";
  components.md FileRow); the full name is in the row's accessible name. Device labels ellipsise (each BeamLine
  half shrinks to fit, max 24ch name / 28ch state, never wrapping). Headlines with device names wrap (max 4 lines
  at 390px: the stage is capped at 12ch).
- **Big lists**: FileList renders a window of 200 rows. Before sending, rows 1–200 then `send.review.more`.
  While sending, the window starts 20 rows before the active row (so it stays in view as files complete), with
  `files.earlier` above and `send.review.more` below. Counts use `Intl.NumberFormat` ("10,000 files, 2.1 GB").
- **Too many items**: dropping more than `manifest.maxEntries` (100,000) stops reading at the limit and shows
  DropZone `error` with `send.drop.tooMany`.
- **Zero bytes**: when every file is 0 bytes (total 0), the percent and the BeamLine fill use files done / files.
- **Stall**: no bytes for 5 s → Time left shows "—" (speed keeps decaying to its true value); a stall longer
  than the resume rules is the reconnecting state, not a stall.
- **200% zoom and 320px width**: no horizontal scrolling (checked in the `.small.png` set): the five-symbol
  tiles shrink, the QR tile caps at the panel width, button labels wrap under 600px, phone action rows stack
  full width, stats put the progress figure on its own row under 400px.
- **Reduced motion**: identical layout, no travel; the glint is hidden and the far node breathes (opacity 1 ↔
  0.4, `--b-dur-loop`) instead.
- **Forced colours**: borders and the beam stay visible (system colours), focus uses Highlight.
- **Connection drop that recovers**: `send-reconnecting` above; no error screen.
