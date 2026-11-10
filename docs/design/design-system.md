# BeamApp design system

Status: locked. This folder is binding for every pixel of the app. Read it with the prototype open
(`design/prototype/index.html`, served from the repo root; screenshots in `design/prototype/shots/`).

| Document | Covers |
|---|---|
| `design-system.md` (this) | idea, principles, colour, type, space, shape, layout, icons, focus, RTL |
| `components.md` | every component: anatomy, props, states, tokens, accessibility, motion |
| `screens.md` | every screen and state, mapped to routes and flow states |
| `motion.md` | every transition, timings, reduced motion, performance rules |
| `copy.md` | voice, every string, the full error catalog |
| `contrast-report.md` | generated contrast ratios for every token pair (do not edit) |
| `review.md` | the design review findings and how each was resolved |

Sources of truth in code: `web/src/styles/tokens.css` (tokens), `base.css` (document defaults and type
roles), `motion.css` (keyframes and motion utilities), `fonts.css` (font imports). The reference CSS for every
component is `design/prototype/proto.css`; Svelte components port those rules into their scoped styles.
`design/tokens/tokens.json` is generated from `tokens.css` by `node design/tools/contrast.mjs`, which also fails
if any required contrast pair drops below WCAG 2.2 AA. Run it after any token change.

## 1. The idea

**The transfer is a beam of light between two devices, and the beam is the interface.** Every screen opens
with the BeamLine: this device on the left, the other device on the right, a track between them. Before
anyone connects the track is empty and the far node is a hollow ring. While waiting, a short glint travels the
track. While bytes flow, the track fills with sodium-amber light from the sender's side. When the last byte
lands, the line is solid and the far node lands with one pulse. The same bar is the progress bar, the
brand mark (two nodes joined by a beam, in the wordmark and favicon) and the status indicator. There is no
spinner anywhere.

The palette comes from the same idea: a warm night (carbon, not navy, not slate) lit by one sodium-amber
beam. Amber is the only accent, and it appears only on the beam, the one primary action per screen, the
focus ring and the "Direct" dot.

## 2. Principles

1. **One statement per screen.** Each screen has one large Bricolage headline that says what is happening or
   what to do, one sentence under it, and one primary action. The right column holds the object of the
   screen: the files, the link, the message.
2. **Show the truth, plainly.** Real sizes, real speeds, real states ("Direct" or "Relayed"). No
   "encrypting", no fake progress, no "Verified" unless the bytes on disk were re-read and matched.
3. **Calm under load.** A 50 GB transfer must feel steady: figures in tabular mono so digits do not dance,
   progress updates at most once per frame, nothing moves except the beam and the figures.
4. **Accent is earned.** If amber is on something, it is the beam, the next thing to press, or where focus is.
5. **Every state is designed.** Waiting, failure, partial success and "your browser can't do this" have
   their own screen and copy, with a way forward.

## 3. Colour

Dark only for v1. Tokens are named by role, so a light theme would only redefine values.

| Token | Value | Role |
|---|---|---|
| `--b-bg` | `#100f0d` | page ground |
| `--b-surface-1` | `#1a1916` | panels, the object column, drop zone |
| `--b-surface-2` | `#23211d` | fields, nested panels, hover fills, emoji tiles |
| `--b-surface-3` | `#2d2a25` | floating: dialog, sheet, toast, selected segment |
| `--b-line` | `#2e2b26` | 1px row rules, empty beam track |
| `--b-line-strong` | `#7d7669` | control borders (secondary button, fields, copy field) |
| `--b-text` | `#f3efe7` | headings, running text, file names |
| `--b-text-2` | `#bdb5a8` | lead sentences, secondary text, ghost buttons |
| `--b-text-3` | `#9c9488` | meta, labels above figures, placeholders |
| `--b-text-disabled` | `#948d81` | disabled labels (still 4.5:1, disabled controls stay legible) |
| `--b-beam` | `#ffb43d` | the beam, primary fill, focus ring, sender node, Direct dot |
| `--b-beam-hover` / `--b-beam-press` | `#ffc56a` / `#f2a224` | primary button states |
| `--b-on-beam` | `#1b1203` | text and icons on amber |
| `--b-beam-text` | `#ffc56a` | amber used as text (stage label, live percent, links) |
| `--b-beam-tint` | `#33270f` | drag-over drop zone, selected row |
| `--b-positive` / `--b-positive-tint` | `#84dca9` / `#16271d` | file done tick, "Checked after saving" |
| `--b-danger` / `--b-danger-tint` / `--b-on-danger` | `#ff8d7e` / `#381b18` / `#2a0c08` | errors, failed rows, destructive |
| `--b-overlay` | `rgb(5 5 4 / 0.72)` | scrim behind dialogs |
| `--b-selection-bg` | `#5a4214` | text selection |

Rules:

- Surfaces are separated by tone steps, not borders. 1px `--b-line` rules appear only between rows of a list
  and in tables. Shadows appear only on floating things (`--b-shadow-float`).
- There is no warning hue: amber is taken by the beam. A warning is neutral surface + icon + words.
- Red is a signal, one per object: the failed row's icon and reason, the error panel, the error node.
- No gradients, no glows, no glass, no blur. The beam is flat amber.
- Every pair used for text passes 4.5:1, every control boundary 3:1 (see `contrast-report.md`, 44 pairs).

## 4. Type

Three self-hosted variable faces, all SIL OFL 1.1 (licences in `design/prototype/fonts/LICENSES.md`):

| Face | Role | Settings |
|---|---|---|
| Bricolage Grotesque Variable | stage headlines, dialog and panel titles, the wordmark | 700, tracking -0.03em (stage) / -0.02em (titles), leading 0.98 / 1.08, `text-wrap: balance` |
| Figtree Variable | everything else: body, labels, buttons, file names | 400 body, 600 labels and buttons |
| JetBrains Mono Variable | figures and codes only: sizes, speed, time, percent, the link, expiry | 500 (600 for the live percent), `tabular-nums`, never for words or labels |

Scale (fluid between 320 and 1440px viewports; values are in `tokens.css`):

| Role | Token | Size | Class |
|---|---|---|---|
| Stage statement | `--b-fs-stage` | 36 → 72px | `.t-stage` (max 14ch) |
| Title | `--b-fs-title` | 24 → 32px | `.t-title`, dialog title |
| Lead | `--b-fs-lead` | 18 → 21px | `.t-lead` (max 60ch, `--b-text-2`) |
| Body (running text) | `--b-fs-body` | 16px, 18px from 960px (ChatterMeter's running text size) | `.t-body`, dialog body, messages |
| UI | `--b-fs-ui` | 16px at every width | buttons, fields, file rows |
| Panel title | `--b-fs-panel` | 20px | panel titles, the wordmark |
| Code tiles | `--b-fs-emoji` / `--b-fs-emoji-sm` | 24 → 32px / 24px | five-symbol tiles |
| Small / label | `--b-fs-small` | 14px | `.t-small`, `.t-label` |
| Meta | `--b-fs-meta` | 13px (the floor for any word) | `.t-meta` |
| Live percent | `--b-fs-figure-xl` | 40 → 76px | `.c-percent` |
| Figure | `--b-fs-figure` | 17px | `.t-figure`, stats values (weight `--b-weight-figure` 500; the live percent `--b-weight-figure-xl` 600) |
| Code | `--b-fs-code` | 16px | `.t-code` |

Rules: sentence case everywhere; no uppercase labels; no letter-spaced small caps; no accented word inside a
headline; headlines must fit in three lines at 390px (copy.md keeps them under 40 characters).

### Fonts

`web/src/styles/fonts.css` imports the three `@fontsource-variable` packages; Vite bundles their woff2 files
into `/assets`, so `font-src 'self'` covers them. Each package declares subsets with `unicode-range`, so only
the latin file downloads for English text. `index.html` preloads one file, the Figtree latin woff2 (the face
that paints first), with `<link rel="preload" as="font" type="font/woff2" crossorigin>` pointing at the
hashed URL Vite emits (use a small Vite `transformIndexHtml` hook or `?url` import to get it). `font-display:
swap` is set by fontsource.

## 5. Space, shape, layout

- **Space**: 4px base. Tokens `--b-space-1` (4) to `--b-space-20` (80). Inside a component use 8/12/16/20/24;
  between blocks 32/40; page padding 64 at the bottom.
- **Margins**: one pair everywhere, `--b-margin` = clamp(16px, …, 48px). Content max width 1200px, centred.
- **Radius**: `--b-radius` 20px for every panel; `--b-radius-inner` 12px for anything inside a panel (fields,
  emoji tiles, QR tile, message body); `--b-radius-pill` for every control and badge. Nothing else.
- **Control height**: 48px (`--b-control`), 36px compact (`--b-control-sm`) on fine pointers only, never under
  44px on touch.
- **Small fixed sizes**: `--b-dot` 8px (path tag dot), icons `--b-icon-sm` 14 / `--b-icon-md` 16 / `--b-icon` 20 /
  `--b-icon-lg` 28. Components use these, never raw pixel sizes.
- **Layout** (`.c-main` in `proto.css`):

| Width | Layout |
|---|---|
| < 600px | one column: stage, then object panel. Dialogs become bottom sheets. Drop zone hidden (touch). |
| 600 – 959px | one column, wider measure. Dialogs centred. |
| ≥ 960px | two columns, 7fr stage / 5fr object, 64px gap, both on one horizontal centre line; the pair is centred vertically in the height under the BeamLine (80px bottom padding). Notice screens (errors without context, login, visitor) use one column. |
| ≥ 1440px | same, capped at 1200px content. |

The BeamLine always spans the full content width under the header, at every width.

## 6. Icons

One set, drawn for BeamApp: `design/icons/icons.svg` (24px grid, 1.75 stroke, round caps, `currentColor`).
Implement as `web/src/ui/icons/Icon.svelte` with a name → path map; render `aria-hidden="true"` at 20px
(16px in field errors, 14px in badges).

| Name | Used for |
|---|---|
| `file` | Choose files, file rows, drop zone idle |
| `folder` | Choose a folder, Save to a folder |
| `text` | Send text |
| `link` | Create link, "works once" fact |
| `copy` | Copy link, Copy text |
| `check` | file done, toast, badge |
| `close` | dismiss (sheet close on touch) |
| `alert` | errors, failed rows |
| `download` | Receive, Download as zip |
| `share` | native Share |
| `retry` | Try again, Send the skipped file |
| `plus` | Add more, Send more, drag-over, New invite |
| `screen` | keep-screen-open banner |
| `qr` | reserved for the M2 "Scan a code" action |
| `lock` | "Nothing is stored online" fact on the receiver landing |
| `mark` | the brand mark (filled, amber) |

Icons sit beside a label, never alone in a tinted box. An icon-only control is an `IconButton` with an
`aria-label`.

## 7. Focus, states, input

- Focus ring: 2px `--b-focus` outline, 3px offset; outlines follow the element's own `border-radius` in current
  browsers (no `border-radius: inherit` hack: it would replace the element's radius with its parent's). Elements focused
  programmatically (stage heading, dialog title, `tabindex="-1"`) show no ring.
- Fields show focus by a 2px inset amber edge instead of the outline.
- Hover only where `(hover: hover)`; press feedback everywhere (`translateY(1px) scale(.99)`).
- `touch-action: manipulation` and no tap highlight on controls (base.css).
- Disabled controls stay legible (`--b-text-disabled` on `--b-surface-2`) and the reason is stated next to them.

## 8. Right-to-left and long content

- Use logical properties only (`inset-inline`, `margin-inline`, `padding-inline`, `text-align: start/end`).
- The BeamLine mirrors in RTL: the sender is on the inline-start side. The whole `.c-track` and every
  `.c-filerow__bar` are mirrored with `scale: -1 1` under `[dir='rtl']` (proto.css), so the fill, the glint and
  the draw all start at the sender's side with no per-animation rules.
- File names, paths, device labels and the link render inside `<bdi>` with `translate="no"`.
- Every text container truncates or wraps on purpose: file names ellipsis on one line (full name in the
  accessible name), link text wraps anywhere, headlines balance, labels in the BeamLine ellipsis at 24ch.

## 9. What the design deliberately does not use

Gradients, glows, glass, blur, drop shadows on resting surfaces, spinners, skeleton shimmer, uppercase
labels, eyebrow labels above headlines, emoji anywhere except the five-symbol code (which is data), icons in
coloured circles, card grids, confetti or celebratory animation, a light theme.
