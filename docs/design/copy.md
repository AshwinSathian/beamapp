# BeamApp copy

Status: locked. Every user-facing string lives here and is used verbatim (implementers put them in
`web/src/ui/copy.ts` as one `as const` object keyed exactly as below). Placeholders are `{name}`.

**Plurals.** A key whose string is written `one: … · other: …` takes a count. In `copy.ts` it is an object
`{ one: '…', other: '…' }` (and `text: '…'` where listed), chosen with
`new Intl.PluralRules('en').select(n)`; never by `n === 1` or by appending "s". Every string that contains a
count is a plural key. A `text:` variant is used when the transfer is text only (no files).

## 1. Voice

Calm, concrete, a little warm. (Type and voice v2, adapted from the ChatterMeter landing page: the rhythm, not
its jokes or motifs.)

- Plain verbs, sentence case, second person. Say what is happening and what to do next.
- Name things by what people see: "link", "folder", "this device", "the other device", "the sender".
- Never: "encrypting", "peer", "handshake", "slot", "WebRTC", "TURN", "relay server", "Oops", "Uh-oh",
  "Something went wrong" as a whole message, exclamation marks, emoji (the five-symbol code is data, not
  decoration), apologies, "Please", "simply", "just", "seamless", and a bare "secure" (say what is true instead:
  "end to end encrypted", "nothing is stored on a server").
- Errors say what happened, whether anything was lost, and the one thing to do.
- Typography: curly apostrophes and quotes (’ “ ”), the ellipsis character (…), a non-breaking space between a
  number and its unit (`1.71 GB`, `48.2 MB/s`, `0:13`), en dash for ranges. Numbers via `Intl.NumberFormat`.
- Loading or in-progress states end with "…" ("Connecting…", "Finalising…").
- **Titles** that are not instructions are noun phrases of five words or fewer ("Link expired", "A note for
  you"). Instructions and statements keep their verb ("Send this link to the other device").
- **One fact per sentence**, 14 words or fewer. Short beats: a fact, then what it means or what to do. Two short
  sentences beat one long one joined by a comma.
- **Warmth comes from contractions and rhythm** ("you’ll", "it’s", "Changed your mind?"), not from jokes.
- **Mid-dot `·`** separates items in a meta line ("Chrome on Android · Direct"). A colon follows a label
  ("Speed: 11.6 MB/s" style labels) or introduces what to do next; it never joins two facts.
- **Hedge where the product cannot promise.** "Usually a second or two", "can be faked", "may be restarting".
  Never hedge what the product guarantees (the lossless claim in `recv.fact.checked.body` stays exact).
- **At most one dry touch per screen**, and only on idle, empty or done states: a small, concrete,
  slightly understated detail in the register of "Asleep, politely" or "Unmute the room.", about moving files
  between devices. **No humour anywhere** that involves errors, the Allow prompt, the five symbols,
  decline or cancel, keys, trust or security claims. A dry touch never promises more than the product does
  ("Verified" only where bytes were re-read; a Relayed path is never called direct).
- Strings not listed in section 9 are unchanged by this pass; the rules above apply to every new or edited one.

## 2. Formats

| Thing | Format | Examples |
|---|---|---|
| Size | 3 significant figures, decimal units (kB, MB, GB, TB), NBSP before unit | `812 B`, `2.4 MB`, `1.71 GB` |
| Progress | `{done} / {total}` in the larger unit of the two | `1.10 / 1.72 GB` |
| Speed | 3 significant figures + `/s`, MB/s below 1 GB/s | `11.6 MB/s`, `1.04 GB/s` |
| Time left | `m:ss` under an hour, `h:mm:ss` above, "—" until the first 2 s of data | `0:13`, `2:04`, `1:12:40` |
| Live percent | integer, floor (never shows 100 until done) | `64` + small `%` |
| Elapsed (done screen) | "{n} seconds" under 2 minutes, then "{m} min {s} s" | `38 seconds` |
| Expiry countdown | `mm:ss` | `14:52` |
| Count | numerals always, grouped with `Intl.NumberFormat` | `3 files`, `1 file`, `10,000 files` |
| Text size | the one binary exception: KB = 1,024 bytes, one decimal, because the limit is 32,768 bytes | `0.1 KB of 32 KB` |

## 3. Shell and BeamLine

| Key | String |
|---|---|
| `app.name` | BeamApp |
| `shell.skip` | Skip to content |
| `shell.invites` | Invites (M2: hidden in M1) |
| `shell.signOut` | Sign out |
| `beam.thisDevice` | This device |
| `beam.noOneYet` | No one yet |
| `beam.shareToConnect` | Share a link to connect |
| `beam.waitingForThem` | Waiting for them |
| `beam.linkNotOpened` | Link not opened yet |
| `beam.openedLink` | Opened your link |
| `beam.theSender` | The sender |
| `beam.waitingForYou` | Waiting for you |
| `beam.deciding` | Deciding |
| `beam.ready` | Ready |
| `beam.filesReady` | one: 1 file ready · other: {n} files ready · text: Note ready |
| `beam.linkOpened` | Link opened. Check the five symbols before you allow. (sharing panel while the Allow prompt is open) |
| `beam.sentAmount` | {size} sent (sender's own end while sending) |
| `beam.receivedAmount` | {size} received (receiver's own end while receiving) |
| `beam.sentOf` | Sent {done} of {total} |
| `beam.receivedN` | one: Received 1 file · other: Received {n} files |
| `beam.reconnecting` | Reconnecting |
| `beam.gone` | Gone |
| `beam.linkExpired` | Link expired |
| `beam.notFound` | Not found |
| `beam.alreadyUsed` | Link already used |
| `beam.declined` | Didn’t allow |
| `beam.untrusted` | Can’t be trusted |
| `beam.outOfDate` | Needs a reload |
| `beam.serverOffline` | Server offline |
| `beam.blocked` | Connection blocked |
| `beam.cantSave` | {app} can’t save files (in-app browser) / Can’t save here |
| `beam.tooBig` | Too big for this browser |
| `beam.left` | Left |
| `beam.cancelled` | Stopped |
| `beam.sending` | Sending |
| `beam.receiving` | Receiving |
| `beam.sent` | Sent |
| `beam.receivedAll` | Received everything |
| `beam.stopped` | Stopped |
| `beam.unreachable` | Couldn’t reach |
| `stage.waiting` | Waiting |
| `stage.connecting` | Connecting… |
| `stage.sending` | Sending |
| `stage.receiving` | Receiving |
| `stage.done` | Done |
| `stage.stoppedAt` | Stopped at {percent}% |
| `stage.notConnected` | Not connected |
| `stage.linkExpired` | Link expired |
| `stage.linkProblem` | Link problem |
| `stage.notAllowed` | Not allowed |
| `stage.notTrusted` | Not trusted |
| `stage.reloadNeeded` | Reload needed |
| `stage.offline` | Offline |
| `stage.blocked` | Blocked |
| `stage.cantSave` | Can’t save |
| `stage.peerLeft` | Other device left |
| `stage.cancelled` | Stopped |
| `stage.tooManyTries` | Too many tries |
| `stage.broke` | Page error |
| `path.direct` | Direct |
| `path.relayed` | Relayed |
| `banner.keepOpen` | Keep this screen open until it’s done. |
| `banner.reconnecting` | Connection dropped. Keep both pages open. (icon `alert`, every pointer type) |
| `progress.announce` | {percent} percent sent / {percent} percent received (screen readers, every 10%) |
| `progress.valuetext` | {percent}%, {done} of {total} (the progressbar's `aria-valuetext`) |
| `progress.valuetextPaused` | {percent}%, paused, reconnecting |
| `doc.title.allow` | Allow {device}? · BeamApp (the tab title while the Allow prompt waits) |
| `doc.title.default` | BeamApp |

Device labels come from the user agent as "{Browser} on {OS}" ("Chrome on Android", "Safari on iPhone",
"Firefox on Windows"); unknown parts become "Browser" / "this device".

## 4. Sender

| Key | String |
|---|---|
| `send.home.title` | Send files straight to another device |
| `send.home.lead` | Pick what to send and get a one-time link. Nothing is stored on a server, so keep this page open until it’s done. |
| `send.home.chooseFiles` | Choose files |
| `send.home.chooseFolder` | Choose a folder |
| `send.home.sendText` | Send text |
| `send.home.iosNote` | Choose from Files to send originals. Photos may be converted. |
| `send.drop.title` | Drop files or a folder |
| `send.drop.hint` | Any size. Folders keep their structure, including the one named “misc”. (dry touch, send-home) |
| `send.drop.overTitle` | Let go to add them |
| `send.drop.overCount` | one: 1 item · other: {n} items |
| `send.drop.reading` | one: Reading 1 item… · other: Reading {n} items… |
| `send.drop.tooMany` | That’s more than 100,000 items. Send a smaller folder, or zip it first. (DropZone error state; the reading stops at `manifest.maxEntries`) |
| `send.text.title` | Send a note or a link |
| `send.text.lead` | Paste up to 32 KB, from an address to a long grocery list. It arrives as text the other person can copy. (dry touch, send-text) |
| `send.text.label` | Text to send |
| `send.text.count` | {used} KB of 32 KB (one decimal, binary KB, formats 2) |
| `send.text.tooLong` | That’s over 32 KB. Send it as a file instead. |
| `send.text.instead` | Send files instead |
| `send.review.title` | one: 1 file, {size} · other: {n} files, {size} |
| `send.review.lead` | Create a link and send it to the other device. It works once, for one device. |
| `send.review.create` | Create link |
| `send.review.addMore` | Add more |
| `send.review.clear` | Clear |
| `send.review.filesTitle` | Files |
| `send.review.more` | one: and 1 more · other: and {n} more |
| `send.review.blobCapNote` | Phones can receive up to {size} in Safari. Larger transfers need a desktop browser on the other end. |
| `send.share.title` | Send this link to the other device |
| `send.share.lead` | It works once. Send it, then come back here to allow them. |
| `send.share.copy` | Copy link |
| `send.share.share` | Share |
| `send.share.cancel` | Cancel |
| `send.share.scan` | Or scan this with the other device’s camera. |
| `send.share.expiry` | Stops working in {mm:ss} if no one opens it. |
| `send.share.qrLabel` | QR code for the link |
| `toast.copied` | Link copied |
| `toast.denied` | Denied. That link no longer works. |
| `toast.stopped` | Stopped |
| `send.review.creating` | Creating… |
| `beam.allowed` | Allowed |
| `send.allow.title` | Someone opened your link |
| `send.allow.device` | It says it’s {device} (meta line; the label comes from their browser and can be faked, so it is never the title) |
| `send.allow.body` | one: If they read out the same five symbols, allow them to receive 1 file. · other: If they read out the same five symbols, allow them to receive {n} files. · text: If they read out the same five symbols, allow them to receive your note. |
| `send.allow.codeLabel` | Ask them which five symbols they see |
| `send.allow.codeHint` | Allow only if all five match. If you can’t check, deny and send a new link. |
| `send.allow.allow` | Allow |
| `send.allow.deny` | Deny |
| `send.connecting.title` | Connecting to {device} |
| `send.connecting.lead` | Finding the quickest route between your devices. Usually a second or two. |
| `send.connecting.slow` | Still trying. Their network is making this slower than usual. (after 8 s) |
| `send.sending.title` | Sending to {device} |
| `stats.sent` | Sent |
| `stats.received` | Received |
| `stats.speed` | Speed |
| `stats.timeLeft` | Time left |
| `send.sending.cancel` | Cancel |
| `send.sending.cancelConfirm` | Stop sending? What’s already arrived stays on their device. |
| `send.sending.cancelYes` | Stop sending |
| `send.sending.cancelNo` | Keep sending |
| `files.title` | Files |
| `files.doneCount` | {done} of {total} done |
| `files.earlier` | one: 1 earlier · other: {n} earlier (first line of a windowed list, screens.md 5) |
| `files.changed` | Changed while sending |
| `files.unreadable` | Couldn’t be read |
| `files.unsendable` | Name can’t be sent as is. Rename it and add it again. |
| `files.tooLargeForSink` | Too large for their browser |
| `files.writeFailed` | Couldn’t be saved on their side |
| `send.done.title` | Sent |
| `send.done.lead` | one: 1 file, {size}, reached {device} in {elapsed}. · other: {n} files, {size}, reached {device} in {elapsed}. |
| `send.done.textLead` | Your note reached {device}. |
| `send.done.after` | That’s the lot. Close this page whenever you like. (NEW, dry touch, send-done only; small text under the lead, shown for files and for a note, never on `send-partial`) |
| `send.done.more` | Send more |
| `send.partial.title` | {done} of {total} files sent (plural on {total}: `one` never occurs here, a single failed file is `failed`) |
| `send.partial.lead.changed` | One file changed on this device while sending, so it was skipped. Send it again with a new link. |
| `send.partial.lead.many` | one: 1 file was skipped. The list shows why. Send it again with a new link. · other: {n} files were skipped. The list shows why. Send them again with a new link. |
| `send.partial.retry` | one: Send the skipped file · other: Send the skipped files |
| `send.partial.done` | Done |
| `leave.confirm` | Leave BeamApp? The transfer will stop. (beforeunload, desktop only; browsers may show their own text) |

## 5. Receiver

| Key | String |
|---|---|
| `recv.landing.title` | Someone is sending you files |
| `recv.landing.lead` | Files go straight from their device to this one. You’ll see what’s coming before anything is saved. |
| `recv.landing.receive` | Receive |
| `recv.landing.host` | Files sent to you through {host} (meta line under the lead; `{host}` = `location.host` in mono, inside `<bdi>`) |
| `recv.fact.once.title` | This link works once |
| `recv.fact.once.body` | After you open it, no one else can use it. |
| `recv.fact.stored.title` | Nothing is stored online |
| `recv.fact.stored.body` | Files never sit on a server, so you both need to stay on the page. |
| `recv.fact.checked.title` | Every byte is checked |
| `recv.fact.checked.body` | What arrives is exactly what was sent, or you’re told it isn’t. |
| `recv.claiming` | Opening… (button label while the claim request runs) |
| `recv.wait.title` | Waiting for the sender to allow you |
| `recv.wait.lead` | The sender will ask which five symbols you see. Read them out exactly as shown. |
| `recv.wait.still` | Still waiting. Ask the sender to check their screen. (replaces the lead after 60 s in `waitingAllow`) |
| `recv.wait.cancel` | Cancel |
| `recv.wait.connectingLead` | Connecting to the sender… |
| `beam.readyToSend` | Ready to send |
| `recv.review.title` | one: 1 file, {size} · other: {n} files, {size} |
| `recv.review.leadFolder` | Choose a folder and they’ll be saved there as they arrive. Folders keep their structure. |
| `recv.review.leadDownload` | They’ll download through your browser as they arrive. |
| `recv.review.leadStaged` | It’s kept in this tab as it arrives. Save it when it’s all here. |
| `recv.review.leadZip` | They’ll download as one zip through your browser. |
| `recv.review.saveFolder` | Save to a folder |
| `recv.review.saveFile` | Save |
| `recv.review.download` | one: Download · other: Download {n} files |
| `recv.review.zip` | Download as zip |
| `recv.review.decline` | Decline |
| `recv.review.filesTitle` | Coming to you |
| `recv.review.zipLarge` | This zip is over 4 GB. If it won’t open, use The Unarchiver (Mac) or 7-Zip (Windows). |
| `recv.review.capNote` | This browser can save up to {size}. For more, open the link on a computer. |
| `recv.receiving.title` | one: Receiving 1 file · other: Receiving {n} files · text: Receiving a note |
| `recv.receiving.finalising` | Finalising… |
| `recv.staged.title` | Ready to save |
| `recv.staged.lead` | The file arrived intact and is waiting in this tab. Save it to keep it. |
| `recv.staged.cta` | Save file |
| `recv.staged.discard` | Discard |
| `recv.staged.warn` | Keep this tab open until the download finishes. |
| `recv.done.folder.title` | Saved |
| `recv.done.folder.lead` | one: 1 file, {size}, is in the folder you chose. Every byte matched what was sent. · other: {n} files, {size}, are in the folder you chose. Every byte matched what was sent. |
| `recv.done.folder.panel` | Saved to {folder} |
| `recv.done.checked` | Checked after saving |
| `recv.done.download.title` | Handed to your browser |
| `recv.done.download.lead` | one: The file arrived intact. {browser} is saving it: check its downloads list to see it finish. · other: All {n} files arrived intact. {browser} is saving them: check its downloads list to see them finish. |
| `recv.done.download.zipLead` | All {n} files arrived intact. {browser} is saving them as one zip: check its downloads list to see it finish. (zip only happens for 2 or more entries) |
| `recv.done.where.title` | Where to look |
| `recv.done.where.safariIos` | Tap the arrow in Safari’s address bar, or open the Files app and go to Downloads. |
| `recv.done.where.chrome` | Open Chrome’s menu and choose Downloads. |
| `recv.done.where.firefox` | Click the arrow in Firefox’s toolbar. |
| `recv.done.zip.title` | Opening the zip |
| `recv.done.zip.body` | Open it and it unpacks into a folder next to it. |
| `recv.done.close` | Close |
| `recv.closed.title` | You can close this tab |
| `recv.closed.lead` | Everything arrived. Nothing else will happen here. (dry touch, recv-closed) |
| `recv.text.title` | A note for you |
| `recv.text.lead` | It’s only on this screen. Copy it before you close the page. |
| `recv.text.copy` | Copy text |
| `toast.textCopied` | Text copied |
| `recv.declined.title` | You declined |
| `recv.declined.lead` | Nothing was saved. Changed your mind? Ask the sender for a new link. |
| `recv.cancelled.title` | You cancelled |
| `recv.cancelled.lead` | Nothing was saved. Changed your mind? Ask the sender for a new link. (shown when the receiver cancels before anything was saved) |

## 6. Owner and other screens

| Key | String |
|---|---|
| `visitor.title` | This BeamApp belongs to someone else |
| `visitor.lead` | If someone is sending you files, open the link they gave you. |
| `visitor.signIn` | Owner sign in |
| `login.title` | Sign in to send |
| `login.label` | Passphrase |
| `login.submit` | Sign in |
| `login.busy` | Signing in… |
| `invites.title` | Invites |
| `invites.lead` | An invite lets one person send you files once, within 24 hours. |
| `invites.new` | New invite |
| `invites.labelField` | Who is it for? (optional) |
| `invites.colFor` | For |
| `invites.colExpires` | Expires |
| `invites.colStatus` | Status |
| `invites.expiresIn` | in {n} h |
| `invites.unused` | Not used |
| `invites.used` | Used |
| `invites.revoke` | Revoke |
| `invites.revokeConfirm` | Revoke this invite? The link stops working at once. |
| `invites.copied` | Invite link copied |
| `notFound.title` | Nothing here |
| `notFound.lead` | Check the link, or ask whoever sent it for a new one. |

## 7. Error catalog

`ErrorCode` ids are fixed (docs/spec/frontend.md 3). Each failed state renders: the stage headline = **Title**,
the lead = **Body**, the actions = **Primary** / **Secondary**. When a **Detail** is given, it appears in the
object column as an `ErrorPanel` (heading + sentence); otherwise the screen uses the single-column notice layout.
"S" = sender, "R" = receiver, "O" = owner pages.

| Code | Who | Title | Body | Primary | Secondary | Detail (heading / sentence) |
|---|---|---|---|---|---|---|
| `link_invalid` | R | This link is incomplete | Part of it is missing, often because a chat app cut it short. Ask the sender to send it again, or to show you the QR code. | — | — | — |
| `slot_not_found` | S, R | This link doesn’t work | S: The server lost this link, usually because it restarted. Your files are still selected; try again for a new link. R: It may have been mistyped, or the sender started over. Ask them for a new one. | S: Try again; R: — | — | — |
| `slot_expired` | S, R | This link has expired | S: A link stops working if nobody opens it within 15 minutes. Your files are still selected; try again for a new link. R: A link stops working after 15 minutes, or when the sender closes their page. Ask them for a new one. | S: Try again; R: — | — | — |
| `already_claimed` | R | This link was already opened | Each link works for one device only. If that wasn’t you, tell the sender and ask for a new link. | — | — | — |
| `sender_declined` | R | The sender didn’t allow this device | Nothing was sent. If you were expecting files, ask them for a new link. | — | — | — |
| `confirm_failed` | S, R | This connection can’t be trusted | The link was changed on its way to this device, or it belongs to a different transfer. Nothing was sent. Start again with a fresh link. | S: Start over; R: — | — | — |
| `proto_mismatch` | S, R | BeamApp needs a reload | One of the two pages is out of date. Reload this page; if the other device sees this too, ask them to reload. | Reload | — | — |
| `host_offline` | S, R | BeamApp can’t reach its server | It may be restarting. Your files are still on your device. Try again in a minute. | Try again | — | — |
| `connect_failed` | S, R | Couldn’t connect the two devices | Their network blocked every route BeamApp tried, including the relay. Nothing was sent. | S: Try again; R: Close | S: Start over | What usually helps / S: Ask them to switch from office or hotel Wi-Fi to mobile data, or to turn off a VPN, then try again. R: Switch from office or hotel Wi-Fi to mobile data, or turn off a VPN, then ask the sender for a new link. |
| `connect_failed_relay_off` | S, R | Couldn’t connect the two devices | A direct connection wasn’t possible, and the relay that usually helps is switched off right now. Nothing was sent. | S: Try again; R: Close | S: Start over | What usually helps / S: Put both devices on the same Wi-Fi, or try again later. R: Put both devices on the same Wi-Fi, then ask the sender for a new link. |
| `webrtc_unavailable` | S, R | This browser is blocking the connection BeamApp needs | A setting, a work policy or a privacy extension has turned off direct connections in this browser. | Copy link | — | What usually helps / Open the link in another browser, or turn off the blocker for this site, then reload. |
| `in_app_browser` | R (and S) | Open this link in your browser | The browser inside this app can’t save files. Open the link in Safari or Chrome and it will work. | Copy link | Open in Chrome (Android only) | — (meta line: "In {app}, tap the three dots at the top right, then Open in browser." when the app is known) |
| `too_large_for_browser` | R | This is too big for this browser | {browser} on this device can save up to {cap}, and this is {size}. Ask the sender for a new link and open it on a computer, or ask them to split it. | Close | — | — (the link is already used and the sender was told) |
| `disk_full` | R | This device ran out of space | one: 1 file was saved. · other: {n} files were saved. · zero (n = 0): Nothing was saved. Then, always: The unfinished one was removed so you don’t keep a broken copy. | Close | — | About {size} more is needed / Free up space, or choose a folder on another drive next time. Then ask the sender for a new link to get the rest. |
| `permission_denied` | R | BeamApp can’t save there | The browser didn’t allow saving to that folder. | Choose a folder | Download instead | — |
| `folder_blocked` | R | Choose a different folder | Chrome doesn’t let websites save straight into {folder}. Make a new folder inside it, or pick another one. | Choose a folder | Download as zip | — |
| `peer_left` | S, R | The other device left | S: They closed the page or lost their connection, so sending stopped. What already arrived is safe on their side. R: The sender closed their page or lost their connection. Finished files are saved; the unfinished one was removed. | S: Send again; R: Close | — | — |
| `cancelled_by_peer` | S, R | S: They stopped receiving / R: The sender stopped sending | Finished files are saved on the receiving device; the unfinished one was removed. S, when they declined or cancelled before the offer was accepted (nothing was sent): title **They declined**, body **Nothing was sent.** | S: Send again; R: Close | — | — |
| `file_changed` | S | (row reason only) Changed while sending | — | — | — | Appears in the file list and the partial screen, never as a full error. |
| `file_unreadable` | S | (row reason only) Couldn’t be read | — | — | — | As above. Common for iCloud files not downloaded yet. |
| `write_failed` | R | This device couldn’t save a file | The browser stopped writing to {folder}. Finished files are saved; the unfinished one was removed. | Close | — | — |
| `rate_limited` | S, R, O | Too many tries | Wait a minute, then try again. | Try again (enabled after 60 s, shows countdown) | — | — |
| `login_failed` | O | (inline field error) That passphrase didn’t match. Try again. | — | — | — | Shown under the field, focus returns to the field. |
| `session_expired` | O | You’ve been signed out | Sign in again to keep sending. Anything you were about to send is still selected. | Sign in | — | — |
| `unexpected` | S, R | This page hit a problem | Nothing was sent past this point. Reload the page to start again. If it keeps happening, tell the owner of this BeamApp. | Reload | — | — |

Picker cancelled is not an error: the flow stays on the review screen. Connection drops that resume on their
own never show an error screen: the BeamLine stage label reads "Reconnecting…" (`stage.reconnecting`) and the
`banner.reconnecting` banner shows until it recovers or the 2-minute resume window ends (then `peer_left`).

`in_app_browser` and `webrtc_unavailable`: Copy link copies the **full** link including `#key`, rebuilt from
memory (`origin + /r/<id>#<key>`), and the address bar is restored to the full link on that screen so the app's
own "Open in browser" carries the key (the screen makes no network call). Without this the link that opens in
the real browser has no key and lands on `link_invalid`.

| Key | String |
|---|---|
| `stage.reconnecting` | Reconnecting… |
| `error.copyLink` | Copy link |
| `error.openInChrome` | Open in Chrome |
| `error.tryAgain` | Try again |
| `error.startOver` | Start over |
| `error.reload` | Reload |
| `error.close` | Close |
| `error.sendAgain` | Send again |
| `error.chooseFolder` | Choose a folder |
| `error.downloadInstead` | Download instead |
| `error.signIn` | Sign in |

## 9. Revision log: type and voice pass (v2)

Every key below changed in this pass; nothing else did. Placeholders and plural forms are intact. "Dry" marks
the four dry touches (one per screen, idle or done states only); "new" is a key that did not exist.
`recv.fact.checked.body` is deliberately **unchanged** ("What arrives is exactly what was sent, or you’re told
it isn’t."): the word "exactly" is the lossless claim and must not soften.

| Key | Before | After | Kind |
|---|---|---|---|
| `send.home.lead` | Pick what to send and you get a one-time link. … | Pick what to send and get a one-time link. … | rhythm |
| `send.drop.hint` | Any size. Folders keep their structure. | Any size. Folders keep their structure, including the one named “misc”. | dry |
| `send.text.lead` | Paste anything up to 32 KB. It arrives … | Paste up to 32 KB, from an address to a long grocery list. It arrives … | dry |
| `send.share.lead` | It works once. Send it, then come back here: you’ll need to allow them. | It works once. Send it, then come back here to allow them. | rhythm |
| `send.connecting.lead` | Finding the fastest path between your devices. This usually takes a second or two. | Finding the quickest route between your devices. Usually a second or two. | rhythm, hedge |
| `send.connecting.slow` | Still trying. Their network is making this harder than usual. | Still trying. Their network is making this slower than usual. | rhythm |
| `send.partial.lead.changed` | One file changed on this device while it was sending, so it was skipped. … | One file changed on this device while sending, so it was skipped. … | rhythm |
| `send.done.after` | (none) | That’s the lot. Close this page whenever you like. | new, dry |
| `recv.landing.lead` | They go straight from their device to this one. … | Files go straight from their device to this one. … | rhythm |
| `recv.fact.stored.body` | The files never sit on a server, so both of you need to stay on the page. | Files never sit on a server, so you both need to stay on the page. | rhythm |
| `recv.wait.lead` | … Read them out exactly. | … Read them out exactly as shown. | rhythm |
| `recv.done.download.lead` | one: … is saving it, so check its downloads list to see it finish. · other: … is saving them, so check … | one: … is saving it: check its downloads list to see it finish. · other: … is saving them: check its downloads list to see them finish. | rhythm |
| `recv.done.download.zipLead` | … saving them as one zip, so check its downloads list … | … saving them as one zip: check its downloads list … | rhythm (follows the line above) |
| `recv.closed.lead` | Everything arrived. Nothing else will happen on this page. | Everything arrived. Nothing else will happen here. | rhythm, dry |
| `recv.declined.lead` | Nothing was saved. If you change your mind, ask the sender for a new link. | Nothing was saved. Changed your mind? Ask the sender for a new link. | rhythm (not a joke) |
| `slot_expired` body | Links stop working after 15 minutes, … | A link stops working after 15 minutes, … | rhythm |
| `host_offline` body | … Your files are safe on your device. … | … Your files are still on your device. … | rhythm |
| `unexpected` title | Something on this page broke | This page hit a problem | rhythm |

Notes. (1) The colon in `recv.done.download.*` introduces what to do next, which the voice rule allows.
(2) No dry touch sits on the receiver landing, the waiting screen, the Allow prompt, any error, review or
declined screen: they involve trust, the five symbols or a decision. (3) `send.done.after` is the only new key;
`copy.ts` gains it and `send.done` renders it as `.t-small` under the lead.

