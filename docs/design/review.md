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

## Checked and kept

- **Dark ground**: warm carbon (`#100f0d`) rather than neutral #111 or navy. The guidelines flag tinted
  near-black as a default, but here it is the night the sodium beam lights, and the owner asked for dark.
- **Large stage headlines (36–72px)** on an app screen go past the app-screen guideline of 32px. Kept on
  purpose: each screen is a single focused step with one statement, not a dashboard read all day. Panel and
  dialog titles stay at 20–32px.
- **Amber primary buttons**: the guideline prefers a near-black or white primary. Amber is kept because it is
  the one accent and marks exactly one action per screen; nothing else in the chrome is amber.
- **JetBrains Mono for figures**: an app-screen allowance ("mono for every figure as one style's decision");
  never used for words or labels.
- **The five emoji**: the only emoji in the product, because they are data (the human cross-check), with an
  accessible name list.
- **Sentence case**: the Vercel guideline asks for Title Case buttons; the brief and copy.md use sentence case
  throughout. Kept.

## Open items for other owners

- The receiver sees the sender only as "The sender". Showing the sender's device label needs the sender to
  send a sealed `peerInfo` too (protocol.md 3.2 has it receiver-only). Recommended; the BeamLine already has
  room for it.
- `spec/emoji.json` should carry a spoken name per emoji (CodeEmoji's `aria-label` lists them).
- `web/index.html` sets `theme-color` `#0b0d12`; it should be `#100f0d` (`--b-bg`) and preload the Figtree latin
  woff2 (design-system.md 4).
