# Components

Status: locked. Each component lives in `web/src/ui/components/<Name>.svelte` and ports its rules from
`design/prototype/proto.css` (class `c-<name>` there; drop the `c-` prefix in scoped styles if you like, keep
every declaration). Props use Svelte 5 runes (`let { … }: Props = $props()`). Strings come from `copy.ts`
(copy.md keys). Tokens only: no hex, no raw durations, no raw type sizes.

**CSP note for the whole file.** The app forbids static `style="…"` attributes. The prototype uses inline
`style` for three dynamic values; in Svelte they become `style:` directives (CSSOM, allowed by CSP):

| Prototype | Svelte |
|---|---|
| `style="--p:0.64"` on `.c-track__fill`, `.c-filerow__bar i` | `style:--p={progress}` |
| `style.setProperty('--i', n)` on `[data-reveal]` | `style:--i={n}` |
| `style.setProperty('--track-w', …)` on `.c-track` | `style:--track-w={`${width}px`}` (from a `ResizeObserver`, not a layout read per frame; only while the track is `glint`) |
| `.c-sas`, file-name split, dialog | no inline style at all: classes only |

Every other value is a class.

---

## Shell

**Anatomy:** skip link → `Header` → `BeamLine` → `Banner` (phones, while transferring) → `<main id="main">`.
No footer. The shell is a flex column, `main` grows (`.c-shell`).

- Header: wordmark link (mark + "BeamApp", `translate="no"`, goes to `/`; Bricolage 700 at `--b-fs-wordmark`
  22px, tracking -0.03em, one text colour: the mark is the only amber), right side owner actions as ghost
  compact buttons: M1 shows `Sign out` only; `Invites` appears from M2. Visitors and receivers see the
  wordmark only.
- Landmarks: `header`, `main`; the BeamLine is `role="group"` with `aria-label="Connection"`.

## BeamLine

The motif and the progress bar. One instance under the header on every screen that involves a transfer.

```ts
interface Props {
  from: { name: string; state: string; node: 'beam' | 'present' | 'empty' | 'error' };
  to: { name: string; state: string; node: 'beam' | 'present' | 'empty' | 'error' };
  track: 'rest' | 'glint' | 'fill' | 'done' | 'error';
  progress?: number;        // 0..1, used by fill and error
  stage?: { text: string; tone: 'beam' | 'quiet' | 'error' };
  path?: 'direct' | 'relayed';
  announce?: string;        // screen reader progress text, updated every 10%
  valuetext?: string;       // progressbar aria-valuetext: copy progress.valuetext / valuetextPaused
}
```

- Layout: row 1 names/states at each end (`.c-beamline__head`; each half is `flex: 1 1 0` and ellipsises, so
  two long labels never overflow at 320px), row 2 node, track, node; row 3 stage label at the start, path tag
  at the end. Full content width at every breakpoint.
- Sender is always on the inline-start side; "This device" is whichever end the viewer is.
- Track states: `rest` (4px empty track, optional static fill), `glint` (empty track + travelling glint, the
  waiting indicator; the glint is 12% wide and `--b-text-3`, never amber, because amber on the track means
  bytes moved), `fill` (8px live bar, `transform: scaleX(progress)`), `done` (full), `error` (danger-tint track,
  fill frozen where it stopped, error node per screens.md "Errors on the BeamLine").
- **Draw rule.** `b-beam-draw` is applied only when the component *mounts* in `rest` with a stored fill, `done`
  or `error` without having shown `fill` in this instance. Going `fill → done` never redraws: the fill is
  already full; only the far node gets `b-arrive`. Track the "has filled" fact in component state.
- RTL: the whole `.c-track` (and each row bar) is mirrored with `scale: -1 1` under `[dir='rtl']`, so fill,
  glint and draw all start at the sender's side without per-animation rules.
- Nodes: sender node always amber; far node `empty` (hollow ring) until someone is there, `present`
  (off-white) when connected, `beam` (amber) when done, `error` (danger ring) on failure.
- Accessibility: in `fill`, the track is `role="progressbar"` with `aria-valuenow` (integer percent, floor),
  `aria-valuetext` ("64%, 1.10 of 1.72 GB"), `aria-valuemin="0"`, `aria-valuemax="100"`, `aria-label`
  "Transfer progress". A visually hidden `aria-live="polite"` region receives `announce` only when it crosses a
  10% boundary. The stage label is plain text with **no** `aria-live` (the focused headline already announces
  the state; screens.md screen-reader rules).
- Motion: draw rule above, glint loops (`b-glint`, `--b-dur-loop`), far node pulses once on done (`b-arrive`),
  fill eases with `--b-dur-fast` linear. Under reduced motion the glint is hidden and the far node gets
  `b-wait-pulse` (opacity 1 ↔ 0.4, `--b-dur-loop`) while the track is `glint`.

## PathTag

`{ path: 'direct' | 'relayed' }`. Small `--b-dot` (8px) dot + word; amber dot for Direct, hollow ring for
Relayed. Hidden while reconnecting. Lives in
the BeamLine foot. Changes are debounced 2 s (engine.md 7). No tooltip; the word is the explanation.

## Banner

`{ icon: 'screen' | 'alert'; text: string; always?: boolean }`. Neutral `--b-surface-2` strip with an amber
20px icon, `role="status"`. `banner.keepOpen` shows only on coarse pointers while sending or receiving;
`always` (`.c-banner--always`) shows on every pointer and is used for `banner.reconnecting`. Text 15px
(`--b-fs-small`).

## Button

```ts
interface Props {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';   // default secondary
  size?: 'md' | 'sm';                                        // sm only on fine pointers; 44px min on touch
  icon?: IconName;                                           // leading icon, 20px
  busy?: boolean;                                            // sets aria-busy, swaps label to the copy's "…" form, keeps width
  disabled?: boolean;
  type?: 'button' | 'submit';
  href?: string;                                             // renders <a> styled as a button
  onclick?: (e: MouseEvent) => void;
  children: Snippet;
}
```

- One `primary` per screen. Pill shape, 48px tall, 24px side padding, Figtree 600 `--b-fs-ui` (17px at every
  width). Under 600px labels may wrap (`white-space: normal`, line height `--b-lh-tight`, 8px block padding) so
  200% zoom never overflows.
- **Action rows** (`.c-actions`): under 600px one full-width button per row in DOM order (primary first; ghost
  last, its label centred). From 600px a wrapping row; a ghost button that starts a row pulls back 16px so its
  label, not its hover fill, aligns with the text above.
- primary: amber fill, `--b-on-beam` label; hover `--b-beam-hover`; pressed `--b-beam-press`.
- secondary: transparent, 1.5px inset `--b-line-strong` ring, hover ring `--b-text-2` + `--b-surface-2` fill.
- ghost: text `--b-text-2`, hover `--b-text` on `--b-surface-2`.
- danger: transparent, danger ring and text (confirm dialogs only).
- disabled: `--b-surface-2` fill, `--b-text-disabled` label, no ring, `cursor: not-allowed`; a sentence next to
  it says why.
- Busy: label becomes the copy's in-progress form ("Signing in…"), button stays enabled-looking but ignores
  clicks; never a spinner.
- Motion: hover lift -2px (hover-capable pointers), press `translateY(1px) scale(.99)`.

## IconButton

`{ icon: IconName; label: string; onclick }`. 44px circle, icon 20px `--b-text-2`, hover `--b-surface-2`.
`aria-label={label}` is required (the type makes it required).

## Icon

`{ name: IconName; size?: 'sm' | 'md' | 'default' | 'lg' }` → `--b-icon-sm` 14 / `--b-icon-md` 16 /
`--b-icon` 20 / `--b-icon-lg` 28. No other sizes: toasts and error panels use 20. Inline SVG from the path map,
`aria-hidden="true"`, `currentColor`.

## DropZone

```ts
interface Props { state: 'idle' | 'over' | 'reading' | 'error'; count?: number; onfiles: (items: DataTransferItemList) => void }
```

- The object column on the sender home at ≥ 960px with a fine pointer. Hidden on coarse pointers (the
  buttons do the job).
- idle: `--b-surface-1`, 2px inset `--b-line`, 64px neutral disc with the file icon, title "Drop files or a
  folder", hint. over: `--b-beam-tint` fill, 2px amber inset, disc turns amber with the plus icon and lifts
  4px (spring). reading: title "Reading {n} items…", the disc stays, no spinner. error: title from the
  error, `--b-danger` icon.
- The whole page accepts drops while the sender is on `pick` (dragging anywhere shows the over state); the
  zone is the visible target.
- Implementation rule (frontend.md and sinks): call `webkitGetAsEntry()` on every item synchronously inside the
  drop handler before any `await`.
- Accessibility: the zone is not focusable; the "Choose files" and "Choose a folder" buttons are the
  keyboard path. `aria-hidden="true"` on the decorative disc.

## FilePicker

Hidden `<input type="file" multiple>` (and a second with `webkitdirectory` for folders, omitted on iOS)
triggered by the Choose buttons. Never shown. On iOS the home screen shows `send.home.iosNote` as meta text.

## FileList and FileRow

```ts
interface FileListProps { title: string; meta: string; rows: FileRowData[]; max?: number }   // max default 200
interface FileRowData {
  id: number; name: string; path?: string; size: number;
  status: 'idle' | 'queued' | 'active' | 'done' | 'failed';
  progress?: number; reason?: string;
}
```

- Panel head: title (Bricolage 700 `--b-fs-panel`) and meta at the end: a total size uses
  `.c-panel__size` (Figtree, tabular, like the row sizes); `files.doneCount` stays Figtree (it is words).
- Row: 56px min, icon (file; check in positive when done; alert in danger when failed) / name (17px,
  `--b-fs-ui`) / size (Figtree 15px, tabular, end-aligned). Name colours: `--b-text` for idle, active and done rows; `--b-text-3` for `queued`.
  Optional second line: path (meta, 14px) or failure reason (danger, 14px). `active` adds a 3px track under name and
  size filling with `--p`.
- **Name split.** The name renders as `<bdi class="fname"><span class="stem">…</span><span class="ext">…</span></bdi>`:
  split at the last `.` when the stem is non-empty and the extension is at most 16 UTF-8 bytes; otherwise the
  whole name is the stem. The stem ellipsises (`min-width: 0`), the extension never shrinks, so the type of the
  file stays visible ("Apartment contract si….pdf").
- Rows separated by 1px `--b-line`, none above the first.
- More than `max` rows: a 200-row window (screens.md 5 "Big lists"): before sending rows 1–200 then "and {n}
  more"; while sending the window starts 20 rows before the active row, with "{n} earlier" above. No
  virtualisation library: the window is a slice.
- Names and paths in `<bdi translate="no">`; the `<li>` gets `aria-label` "{name}, {size}, {status}" so the
  ellipsis never hides information from screen readers.

## SizeBadge

Not a separate component: sizes render with `formatSize()` (copy.md 2) in a `.t-figure` span (Figtree, tabular).

## ShareCard and QRCode

ShareCard is the object column on the sharing screen: QR tile, the line "Or scan this…", and the full link
as wrapping mono text (`translate="no"`, selectable; one of the few strings that stay JetBrains Mono). The Copy and Share buttons live in the stage actions,
not in the card.

```ts
interface QRProps { value: string; label: string }   // label = copy send.share.qrLabel
```

- QR: light tile (`--b-text` background, `--b-bg` modules), 16px padding, `--b-radius-inner`,
  `min(208px, 100%)` (`min(232px, 100%)` at ≥ 960px) so it never overflows a 320px screen, error correction M,
  quiet zone 4 modules inside the tile. Generated as SVG with `uqr`
  (lazy-loaded). `role="img"` + `aria-label`.
- Share button only when `navigator.share` exists; it shares `{ url }` only (no title text that could leak
  into previews).

## CopyField

`{ value: string; label: string; buttonLabel: string }`. A pill field with the value in mono (a technical string; ellipsis,
`direction: ltr`) and an inset primary or secondary button, `--b-control-sm` tall (`--b-touch` on coarse
pointers). Used for invite links (M2). Copy uses
`navigator.clipboard.writeText` and shows the toast; if the clipboard is unavailable, select the text and show
"Press Ctrl+C or ⌘C to copy".

## CodeEmoji

```ts
interface Props { symbols: string[]; names: string[]; size?: 'md' | 'sm' }   // 5 each, from spec/emoji.json
```

- A row of five square tiles, each column at most 64px (`repeat(5, minmax(0, 64px))`, `sm` 52px), so it fits
  320px (`aspect-ratio: 1`, `--b-surface-2`, `--b-radius-inner`, emoji `--b-fs-emoji` 24→32px, `sm`
  `--b-fs-emoji-sm`). Under the row, the **five spoken names on one line**, in order, each followed by a
  middle dot but the last (14px `--b-text-2`). Each name is `white-space: nowrap`, so the line wraps only
  between names, never inside one: a name broken mid-word in a 64px column is hard to read aloud. Emoji are
  drawn differently on every platform; the words are what two people compare aloud.
- Markup: the tiles are one `aria-hidden="true"` group; the names are an `<ol role="list">`, one `<li>` per
  name, the dots `aria-hidden`. No `aria-label`: the visible names are the accessible text.
- Names come from `spec/emoji-names.json` (same order as `spec/emoji.json`), shown in lower case.
- Shown in the sender's Allow dialog and on the receiver's waiting screen.

## AllowPrompt (Dialog)

```ts
interface Props { device: string; count: number; symbols: string[]; names: string[]; onallow: () => void; ondeny: () => void }
```

- Native `<dialog>` opened with `showModal()`, `role="alertdialog"`, `aria-labelledby` the title,
  `aria-describedby` the body. Contents, in order: title `send.allow.title` ("Someone opened your link"), meta
  line `send.allow.device` ("It says it’s {device}", device in `<bdi>`), body `send.allow.body` (plural/text),
  label `send.allow.codeLabel`, CodeEmoji with names, hint `send.allow.codeHint`, actions Deny (secondary) then
  Allow (primary). The device label is never the title: user agents can be faked; the five symbols are the
  check.
- Initial focus goes to the **title** (`tabindex="-1"`), not to Allow: allowing a device must be a deliberate
  press, and Enter must not accept by accident. Esc = Deny.
- ≥ 600px: centred, max 480px, `--b-surface-3`, `--b-shadow-float`, 32px padding. < 600px: bottom sheet, full
  width, top corners rounded, safe-area padding, buttons in two equal columns.
- Backdrop: `.c-dialog::backdrop { background: var(--b-overlay) }` (no scrim element); the dialog has
  `overscroll-behavior: contain`; page scroll is locked by `html:has(dialog[open]) { overflow: hidden }`
  (base.css).
- Motion (CSS only, proto.css `.c-dialog`): open uses `@starting-style` (opacity 0, translateY 12px, scale
  .98; on phones translateY 100%); close transitions opacity over `--b-dur-fast` with `overlay` and `display`
  `allow-discrete`, so `close()` fades out before the element leaves the top layer. Backdrop fades the same way.

## Dialog (generic) and Sheet

Same shell as AllowPrompt for the cancel confirmation and invite revocation: title, one sentence, actions
(the safe action first, the consequential one as primary or danger). Initial focus on the safe action.

## StageHeader

```ts
interface Props { title: string; lead?: string; focusOnMount?: boolean }
```

The `<h1 class="t-stage" tabindex="-1" aria-describedby="<lead id>">` and lead (`.t-lead` with that id). On
every flow state change the new heading receives focus (frontend.md 5) without a ring, and its lead is read
with it. `text-wrap: balance`, max 12ch. While a transfer runs (sending, receiving, reconnecting) the heading
uses `.t-title` instead: the live percent is the statement.

## ProgressFigure (percent) and Stats

```ts
interface Props { percent: number; doneBytes: number; totalBytes: number; bytesPerSec: number | null; secondsLeft: number | null; role: 's' | 'r' }
```

- Percent: `.c-percent`, Bricolage 600 with `tabular-nums` (`--b-fs-figure-xl`, 44 → 88px), amber text, small `%` in `--b-text-2`. `aria-hidden` (the BeamLine
  progressbar is the accessible source).
- Stats: a `<dl>` grid of three pairs (Sent or Received / Speed / Time left) on one row
  (`repeat(3, auto)`); under 400px the first pair takes its own row and the other two share the next. Label
  (`dt`) meta 14px, value (`dd`) Figtree 18px weight 500 tabular, `white-space: nowrap`. Values show "—" until 2 s of data, after 5 s without
  bytes (time left), and while reconnecting (speed and time left).
- `Finalising…`: `.c-percent__sub` directly under the percent while the last file's `close()` runs.
- Update at most once per animation frame from a single rAF loop that reads the latest engine counters.

## ProgressRing

Not used. The BeamLine and the file row bar cover every progress need. (Listed so nobody adds one.)

## Toast

`{ text: string; icon?: 'check' }`. Bottom centre, pill, `--b-surface-3`, shadow, 20px icon, visible
`--b-dur-toast` (2.4 s), one at a time (a new toast replaces the old). Never carries an action. The
`role="status"` element is a container that is always in the DOM (empty when no toast shows); only its
content changes, so screen readers announce every toast.

## ErrorPanel

```ts
interface Props { heading: string; body: string }
```

Object column for errors with a Detail entry in copy.md: `--b-danger-tint` panel, danger 20px alert icon +
heading in danger (Bricolage 700, `--b-fs-panel` 20px, tracking -0.02em, balanced), body in `--b-text` (max 52ch, `text-wrap: pretty`). **No `role="alert"`**: the focused headline (described by its lead)
already announces the error; the panel is read in normal order. It adds the "what usually helps" detail.

## Notice layout (errors without detail, login, visitor, not found)

`.c-main--single`: one column, stage only. The BeamLine stays when the error belongs to a transfer (with
`track="error"`), and is omitted on login, visitor and not-found.

## Facts list

`{ items: { icon: IconName; title: string; body: string }[] }`. Up to three short facts (receiver landing
icons: `link`, `lock`, `check`), amber 20px icons
(no containers), title 600 + body `--b-text-2` 15px (`--b-fs-small`). Used on the receiver landing panel and the "where to
look" panel after a browser download.

## TextMessage

`{ body: string }`. `<pre>` in `--b-surface-2`, `--b-radius-inner`, `white-space: pre-wrap`,
`overflow-wrap: anywhere`, max-height 50vh with scroll, then a primary "Copy text". The text is rendered as
text (never HTML) and URLs in it are not auto-linked. Never `text-wrap: balance` (it is the user's text, wrapped as written).

## TextComposer

`{ value: string; maxBytes: number }`. Labelled textarea (min 200px tall, vertical resize), hint with a live
byte count (`aria-describedby`); over the limit the hint turns into a danger field error and Create link is
disabled with that sentence beside it.

## Segmented control

Not used in v1 (Files and Text are separate entry points). The `.c-seg` rules stay in proto.css for M2.

## EmptyState

There is no generic empty state: the sender home is the empty state (headline, actions, drop zone), and
lists never render empty (a transfer always has at least one entry or text).

## Loading pattern (spinner-free)

1. Buttons: label switches to its "…" form (`busy`).
2. Waiting for a person or a network: the BeamLine glint plus the stage label.
3. Reading a dropped folder: DropZone `reading` state with the count rising.
4. Finalising a large file: "Finalising…" directly under the percent (`.c-percent__sub`) while `close()` runs.
Nothing else. No skeletons, no shimmer, no spinners.

## LoginForm

Single field form in a panel: label "Passphrase", `type="password"`, `autocomplete="current-password"`,
`name="passphrase"`, paste allowed, then primary "Sign in" (busy "Signing in…"). Error: field gets
`aria-invalid="true"`, inline `.c-field__error` with the alert icon tied by `aria-describedby`, focus returns to
the field. 429: the rate_limited copy replaces the error line.

## InviteList (M2)

A `<table>` in a panel: For / Expires / Status / action. Headers 14px `--b-text-3` sentence case, 1px
`--b-line` row rules, expiry Figtree tabular. Status "Not used" plain text, "Used" positive badge. Revoke is a ghost
compact button that opens the confirmation dialog. New invite: primary in the stage, opens a sheet with the
optional label field, then shows the invite link in a CopyField.

## Badge

`{ tone: 'positive' | 'danger'; icon?: IconName; text: string }`. 24px pill, tint background, same-hue text,
14px 600. Used for "Checked after saving" and "Used".

## Type at a glance (as built)

One place to check a component against the scale. Faces: D = Bricolage, F = Figtree, M = JetBrains Mono.

| Component | Face and size | Notes |
|---|---|---|
| Shell wordmark | D 700, 22px | tracking -0.03em, single colour |
| Button | F 600, 17px | `sm` 15px; controls 48px (36px fine pointer `sm`, 44px minimum on touch) |
| Badge | F 600, 14px | |
| Banner, Toast, Facts body | F, 15px | |
| Stats | `dt` F 14px; `dd` F 500 18px | tabular, nowrap |
| Live percent | D 600, 44 → 88px | tabular, amber |
| FileRow | name F 17px; size F 15px tabular; path and reason F 14px | |
| CodeEmoji | glyph 24 → 32px; spoken name F 14px | tiles unchanged |
| Panel title, ErrorPanel heading | D 700, 20px | -0.02em, balanced |
| Dialog title, drop zone title | D 700, `--b-fs-title` | -0.025em, balanced |
| Share link, host name, invite link | M, 14–16px | the only mono |
| TextMessage | F 16/18px | user text, no balance |

