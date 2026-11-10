# Screens

Status: locked. Every screen below exists in the prototype (`design/prototype/index.html?s=<id>`) with phone
(390×844) and desktop (1440×900) screenshots in `design/prototype/shots/<id>.{phone,desktop}.png`. Strings are
copy.md keys. Build each screen to match its screenshot; where this document and a screenshot disagree, this
document wins and the prototype gets fixed.

Every screen shares: Header, BeamLine (unless noted), `main` with the stage on the inline-start side and the
object column on the inline-end side at ≥ 960px (one column below). On every flow state change, focus moves to
the new `<h1>` and the stage parts rise once (motion.md 2).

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
| receiver | `reviewing`, `choosingDestination` | `recv-review` | Waiting |
| receiver | `receiving` | `recv-receiving` | Receiving |
| receiver | `done` | `recv-done-folder` (File System Access) or `recv-done-download` (browser download) or `recv-text` (text only) | Done |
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
- Object: DropZone idle (≥ 960px, fine pointer). Phones show no object column.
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
  `navigator.share`; on touch devices Share becomes primary and Copy link secondary), Cancel (ghost); expiry
  line with a live mm:ss countdown (`slot.waitingTtlMs`).
- Object: ShareCard (QR, scan line, full link).
- Copy shows the `toast.copied` toast.

### send-allow (`allowPrompt`)
- The sharing screen stays underneath; BeamLine to = receiver's device label, node `present`.
- AllowPrompt dialog / sheet. Allow → `connecting`; Deny → send `deny`, return to `send-home` with the
  files still selected and a toast "Denied. That link no longer works."

### send-connecting (`connecting`, `offering`)
- BeamLine: to-state "Allowed", glint, stage "Connecting…".
- Stage: `send.connecting.title`, `send.connecting.lead`; after 8 s the lead becomes
  `send.connecting.slow`. Cancel (ghost).
- Object: FileList with rows `queued`.

### send-sending (`sending`)
- BeamLine: track `fill`, stage "Sending", PathTag. Phones: Banner `banner.keepOpen`.
- Stage: `send.sending.title`, live percent, Stats (Sent / Speed / Time left), Cancel (ghost → confirmation
  dialog `send.sending.cancelConfirm`).
- Object: FileList with `done`, one `active` row with its bar, `queued` rows; head meta `files.doneCount`.
- Nothing else moves. Updates once per animation frame.

### send-done (`done`)
- BeamLine track `done`, far node `beam` with one pulse, stage "Done", PathTag stays.
- Stage: `send.done.title`, `send.done.lead` (or `send.done.textLead`), Send more (primary).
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
- Stage: `recv.landing.title`, `recv.landing.lead`, Receive (primary, download icon; busy "Opening…").
- Object: Facts (works once, nothing stored, every byte checked).
- Nothing touches the network until Receive is pressed (link previewers must not claim the slot). The
  fragment is stripped from the address bar on load.

### recv-waiting-allow (`handshaking`, `waitingAllow`, `connecting`)
- BeamLine: from-state "Deciding", to node `present`, glint, stage "Waiting" (then "Connecting…").
- Stage: `recv.wait.title`, `recv.wait.lead`, CodeEmoji (shown once keys exist; before that the row is not
  rendered and the lead reads "Connecting to the sender…"), Cancel (ghost).
- Single column (no object).

### recv-review (`reviewing`, `choosingDestination`)
- BeamLine from-state "Ready to send", to node `present`, track `rest`, stage "Waiting".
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
- When the last chunk is written and `close()` is running: sub-text `recv.receiving.finalising` under the
  percent.

### recv-done-folder (`done`, File System Access)
- `recv.done.folder.title`, `recv.done.folder.lead`, optional positive badge "Checked after saving" (only when
  read-back verification ran and passed), Close (secondary).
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
Open in Chrome on Android, meta instruction).

## 4. Owner and other screens

- `visitor-home`: notice layout, no BeamLine, `visitor.*`, "Owner sign in" as a text link.
- `login`: notice layout, no BeamLine, title `login.title`, LoginForm in a panel under the title (max 480px).
  The prototype shows the error state; the default has no error line.
- `invites` (M2): notice layout, title, lead, New invite (primary), InviteList panel.
- `not-found`: notice layout, `notFound.*`.

## 5. States every screen must handle

- **Long names**: file names ellipsis in rows (full name in the row's accessible name), device labels ellipsis
  at 24ch in the BeamLine, headlines with device names wrap (max 3 lines at 390px).
- **Big lists**: FileList shows 200 rows then "and {n} more".
- **200% zoom and 320px width**: no horizontal scrolling; the BeamLine labels may wrap to two lines each.
- **Reduced motion**: identical layout, no travel, glint shown as a static segment.
- **Forced colours**: borders and the beam stay visible (system colours), focus uses Highlight.
- **Connection drop that recovers**: stage sub-text "Reconnecting…", BeamLine fill freezes, no error screen.
