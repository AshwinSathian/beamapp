# Design review

Two review rounds on the prototype, at 390×844 and 1440×900 with reduced motion, covering every screen. The
rubrics were the loupe skill (Apple HIG principles applied to the web, slop catalogue, red-team stance), the
Vercel Web Interface Guidelines (fetched 2026-11-10), the design-taste-frontend app-screen rules and
WCAG 2.2 AA. Contrast was measured by `design/tools/contrast.mjs` (44 of 44 pairs pass).

The full loupe workflow (profile file, competitor landscape research, Playwright MCP measurement runner)
was not run: this is a static prototype with no running app. The browser-measured checks are done again in
e2e (axe) once the app exists.

## Round 1 findings and resolutions

| # | Impact | Where | Finding | Resolution |
|---|---|---|---|---|
| 1 | Major | all phone screens with a transfer | The BeamLine squeezed its track between two long labels; on a phone the beam was about 150px wide, so the motif and the progress bar almost disappeared. | Labels moved to their own row above the beam; the beam always spans the full width (`.c-beamline__head`). |
| 2 | Major | shell | The phone banner sat in a `1fr` grid row and grew to 150px on desktop. | Shell became a flex column with `main` growing; the banner shows only on coarse pointers. |
| 3 | Major | `send-sharing` phone | The Copy and Share actions sat about 1,200px down, under a facts list and the QR code. Sharing the link is the screen's one job. | Actions moved into the stage under the lead; the facts list was removed; the panel holds QR, scan line and the full link. Share becomes primary on touch devices. |
| 4 | Major | `send-allow` | Allow had `autofocus`: pressing Enter on a surprise dialog would let an unknown device receive the files. | Initial focus goes to the dialog title; Esc means Deny; Allow needs a deliberate press. |
| 5 | Major | `recv-error-disk` | Copy promised that receiving "picks up from where it stopped" after a disk-full error, but the engine treats a write failure as fatal (engine.md 4). | Copy now says finished files are kept, the unfinished one removed, and to ask for a new link. Action is Close. |
| 6 | Minor | object panels | Panels stretched to the stage column's height (an error panel had 100px of empty tint). | `align-self: start` on everything in `.c-main`. |
| 7 | Minor | file rows with a path | The path ran inline after the name ("IMG_2041.HEICPhotos/Alfama"). | `.c-filerow__text` grid stacks name and path. |
| 8 | Minor | stats | Words inside the mono stats ("of", "About 13 s") made labels look like code. | Values are figures only (`1.10 / 1.72 GB`, `0:13`); labels carry the words. |
| 9 | Minor | stage label | A small amber label above every headline read as a decorative eyebrow. | The stage label moved into the BeamLine foot, where it reads as the beam's status. |

## Round 2 findings and resolutions

| # | Impact | Where | Finding | Resolution |
|---|---|---|---|---|
| 10 | Major | BeamLine | Own-device naming was inconsistent ("This Mac" on the sender, "Safari on iPhone / This device" on the receiver). | The viewer's own end is always named "This device", with the browser label as its state line. |
| 11 | Minor | drop zone | A download arrow on the send screen's drop target said the opposite of what happens. | Idle disc shows the file icon; drag-over shows plus. |
| 12 | Minor | `send-allow`, dialog titles | The programmatic focus on the title drew the amber ring around the heading. | `[tabindex='-1']:focus-visible` has no outline (base.css). |
| 13 | Minor | `recv-landing` | The facts panel lost its padding (`.c-facts` reset overrode `.c-panel`). | `.c-panel.c-facts` restores panel padding. |
| 14 | Minor | all screens | A repeated footer sentence ("Nothing is stored on a server") duplicated the leads on every screen. | Footer removed. |
| 15 | Polish | copy | Straight apostrophes, sizes without non-breaking spaces, "Connecting" without an ellipsis. | Curly apostrophes, NBSP before units, "Connecting…". Rules recorded in copy.md 1. |
| 16 | Polish | controls | No `touch-action: manipulation`, default tap highlight, scrim without `overscroll-behavior: contain`. | Added in base.css and the dialog scrim. |
| 17 | Polish | names, wordmark, link | Auto-translate could mangle file names and the brand. | `translate="no"` on `<bdi>` names, the wordmark and the link text. |

## Round 3: independent hostile review (2026-11-10) and resolutions

An independent reviewer read the docs, tokens, prototype and 18 screenshots. Every finding was resolved
below; the 320×640 shot set (`*.small.png`, 12 screens) was added to prove the reflow fixes.

| # | Impact | Finding | Resolution |
|---|---|---|---|
| B1 | Blocker | In-app browser and `webrtc_unavailable`: the fragment is stripped on load, so "Open in browser" and Copy link lose the key | copy.md 7 and screens.md "Receiver errors": restore the full URL with its `#key` on those screens and copy the full link from memory. (The router/flow change itself belongs to frontend.md 7; flagged to the main thread.) |
| B2 | Blocker | 320px reflow failed: emoji row 312px, QR tile 240px, unwrapping buttons | `.c-sas` is a `repeat(5, minmax(0, 64px))` grid with `aspect-ratio` tiles and `--b-fs-emoji` (24→32px); QR `min(208px, 100%)`; buttons wrap under 600px. Verified in `send-allow.small`, `recv-waiting-allow.small`, `send-sharing.small`. |
| B3 | Blocker | Allow prompt led with a spoofable device label and made the symbol check optional | Title "Someone opened your link"; device demoted to a meta line "It says it’s {device}"; label "Ask them which five symbols they see"; hint "Allow only if all five match…"; receiver lead "The sender will ask which five symbols you see. Read them out exactly."; spoken names visible under every tile. |
| B4 | Blocker | No plural rules ("All 1 files") | copy.md: every count string is a `one:` / `other:` key (plus `text:` where a text-only send changes the sentence) selected with `Intl.PluralRules`; `disk_full` has an explicit zero sentence. |
| B5 | Blocker | `done` redrew the beam from zero after a full fill | Draw rule (components.md BeamLine, motion.md): `b-beam-draw` only when the BeamLine mounts into rest-with-fill, done or error without having shown `fill`; `fill → done` changes only the far node (`b-arrive`). |
| M1 | Major | Waiting glint looked like 18% progress; reduced motion froze it at the start | Glint is 12% wide and neutral `--b-text-3`; under reduced motion it is hidden and the far node breathes (opacity, `--b-dur-loop` 1600ms, new token). |
| M2 | Major | The sender leaves to share the link and nothing calls them back | Lead "It works once. Send it, then come back here: you’ll need to allow them."; `document.title` rule (`doc.title.allow`); phone resync on `visibilitychange`. |
| M3 | Major | Every file name rendered `--b-text-2`; queued rows looked the same | Override deleted; names `--b-text`, queued `--b-text-3`. |
| M4 | Major | Ellipsis hid the extension | Stem/extension split (components.md FileRow; `.c-fname`). |
| M5 | Major | No reconnecting screen; Finalising placed in two different spots; glint-on-unfilled had no CSS | New `send-reconnecting` (frozen fill, quiet "Reconnecting…", `banner.reconnecting` on every pointer, "—" figures, paused valuetext); Finalising is `.c-percent__sub` under the percent only; the glint-on-unfilled idea was dropped. |
| M6 | Major | Receiver Close did nothing in a user-opened tab | `window.close()`, then after 150 ms `recv-closed` ("You can close this tab"). |
| M7 | Major | Only three error codes had BeamLine states | screens.md table maps every ErrorCode to a stage label, the failing end's node and both end states; `slot_expired` now marks the sender's end. |
| M8 | Major | Prototype strings missing from copy.md; "0.72 GB" broke the 3-figure rule | Added `beam.*` keys (gone, sentOf, receivedN, linkOpened, cantSave…); disk detail is "720 MB". |
| M9 | Major | Prototype vs docs: Share order on touch, scrim div vs `<dialog>`, FSA on Android, Deny target, wrapping labels | Phone shots show Share first; prototype uses a native `<dialog>` with `::backdrop`, `@starting-style` and `allow-discrete` close; review shows Chrome on Windows; Deny returns to `send-review`; labels ellipsise per half. |
| M10 | Major | Progress bars did not flip in RTL | `[dir='rtl'] .c-track, .c-filerow__bar { scale: -1 1 }`; the old per-animation RTL rule was removed. |
| M11 | Major | Raw values, duplicate and dead CSS | New tokens `--b-fs-panel`, `--b-fs-ui`, `--b-fs-emoji(-sm)`, `--b-dot`, `--b-icon-*`, `--b-weight-figure-xl`, `--b-dur-loop`, `--b-dur-toast`; duplicate BeamLine rules, `.c-footer`, `.c-figure-row` and `.c-node{order:2}` deleted. |
| M12 | Major | Screen readers heard each change three times | One announcement: focus to the `<h1>` described by its lead; no `aria-live` on the stage label; no `role="alert"` on ErrorPanel; progressbar `aria-valuetext`; persistent toast container. |
| M13 | Major | Ragged phone action rows | Under 600px `.c-actions` is one full-width column; from 600px a leading ghost button pulls back 16px. |
| M14 | Major | A stranger got no trust cue on the landing | No owner name (ADR: no owner identity on the frontend); the meta line "Files sent to you through {host}" shows the host in mono; the privacy fact uses the new `lock` icon. |
| m | Minor | Sending hierarchy repeated "Sending" four times | During a transfer the headline is `.t-title`; the own end's state shows the amount ("1.10 GB sent"). |
| m | Minor | Stats wrapped 2+1 | Three on one row; under 400px the progress figure takes its own row. |
| m | Minor | Mixed fonts for sizes | Panel-head totals use `.c-panel__size` (mono until type v2, now Figtree tabular; see the v2 section). |
| m | Minor | "Waiting" stage label on review | Hidden on `recv-review`. |
| m | Minor | Edge states unspecified | screens.md 5: 0-byte totals, 100k-item cap (`send.drop.tooMany`), windowed list with `files.earlier`, 5 s stall rule, `recv.wait.still` after 60 s. |
| m | Minor | Invites (M2) in the M1 header | M1 header shows Sign out only. |
| m | Minor | "32 KB" vs "32,768 bytes" | `{used} KB of 32 KB`, binary KB documented as the one exception. |
| m | Minor | `:focus-visible { border-radius: inherit }` | Deleted. |
| P1 | Parity | ChatterMeter body text is 18px | `--b-fs-body` is 18px from 960px for running text; controls stay 16px via `--b-fs-ui`. |
| P2 | Parity | ChatterMeter lands objects with a spring | `data-reveal="object"` rises with `--b-ease-spring`. |
| P3 | Layout | Generic "headline left, card right" with an empty lower 40% | Desktop composition: stage and object share one centre line and the pair is centred under the BeamLine spine. |

## Checked and kept

- **Dark ground**: warm carbon (`#100f0d`) rather than neutral #111 or navy. The guidelines flag tinted
  near-black as a default, but here it is the night the sodium beam lights, and the owner asked for dark.
- **Large stage headlines (40–84px since type v2; 36–72px before)** on an app screen go past the app-screen guideline of 32px. Kept on
  purpose: each screen is a single focused step with one statement, not a dashboard read all day. Panel and
  dialog titles stay at 20–36px.
- **Amber primary buttons**: the guideline prefers a near-black or white primary. Amber is kept because it is
  the one accent and marks exactly one action per screen; nothing else in the chrome is amber.
- **JetBrains Mono for figures**: superseded by type v2 (below). Figures are tabular Bricolage/Figtree; mono is
  kept only for technical strings (the link, the host name, the invite link) and never for words or labels.
- **The five emoji**: the only emoji in the product, because they are data (the human cross-check), with an
  accessible name list.
- **Sentence case**: the Vercel guideline asks for Title Case buttons; the brief and copy.md use sentence case
  throughout. Kept.

## Open items for other owners (resolved)

- `spec/emoji-names.json` now holds short, lower-case spoken names (at most 12 characters, unique), same order as
  `spec/emoji.json`.
- B1 (restore the full link on `in_app_browser` and `webrtc_unavailable`) is in frontend.md 2/7, `app/router.ts`
  (`receiveUrl`, `restoreLink`) and `flows/receiver.ts` (`initialReceiverEffects`), with tests.

## Type and voice v2 (owner decisions)

Adapted from the ChatterMeter landing page; Beam keeps its own dark, amber, BeamLine identity and takes no
motifs from it (no folder imagery, no two-tone lowercase wordmark, no uppercase eyebrows). Colour is unchanged,
so `contrast-report.md` is unchanged; it makes no claim about 13px text. The floor for any word is now 14px.

| # | Decision | Where |
|---|---|---|
| T1 | Full type-scale adaptation: stage 40 → 84px at 12ch, title 26 → 36px, lead 19 → 24px at 46ch, UI 17px, small 15px, meta 14px, live percent 44 → 88px, body measure 52ch, balance on headings and `dt`, pretty on running text | design-system.md 4, tokens |
| T2 | Figures leave JetBrains Mono for Bricolage (live percent) and Figtree (everything else), always `tabular-nums`; mono only for technical strings | design-system.md 4, components.md |
| T3 | Voice: rhythm edits plus at most one dry touch per screen on idle, empty or done states only; none near errors, the Allow prompt, the five symbols, decline or cancel, keys or trust | copy.md 1 and 9 |
| T4 | `recv.fact.checked.body` keeps "exactly": the lossless claim is not softened | copy.md 9 |

Prototype screenshots in `design/prototype/shots/` predate this pass and are stale until reshot.

