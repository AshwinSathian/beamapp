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
| `style.setProperty('--track-w', …)` on `.c-track` | `style:--track-w={`${width}px`}` (from a `ResizeObserver`, not a layout read per frame) |

Every other value is a class.

---

## Shell

**Anatomy:** skip link → `Header` → `BeamLine` → `Banner` (phones, while transferring) → `<main id="main">`.
No footer. The shell is a flex column, `main` grows (`.c-shell`).

- Header: wordmark link (mark + "BeamApp", `translate="no"`, goes to `/`), right side owner actions
  (`Invites` from M2, `Sign out`) as ghost compact buttons. Visitors and receivers see the wordmark only.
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
}
```

- Layout: row 1 names/states at each end (`.c-beamline__head`), row 2 node, track, node; row 3 stage label at
  the start, path tag at the end. Full content width at every breakpoint.
- Sender is always on the inline-start side; "This device" is whichever end the viewer is.
- Track states: `rest` (4px empty track, optional static fill), `glint` (empty track + travelling glint, the
  waiting indicator), `fill` (8px live bar, `transform: scaleX(progress)`), `done` (full, draws once),
  `error` (danger-tint track, fill frozen where it stopped, far node `error`).
- Nodes: sender node always amber; far node `empty` (hollow ring) until someone is there, `present`
  (off-white) when connected, `beam` (amber) when done, `error` (danger ring) on failure.
- Accessibility: in `fill`, the track is `role="progressbar"` with `aria-valuenow` (integer percent),
  `aria-valuemin="0"`, `aria-valuemax="100"`, `aria-label` "Transfer progress". A visually hidden
  `aria-live="polite"` region receives `announce` only when it crosses a 10% boundary. The stage label is
  plain text (the headline already carries the state).
- Motion: track draws on arrival (`b-beam-draw`), glint loops (`b-glint`), far node pulses once on done
  (`b-arrive`), fill eases with `--b-dur-fast` linear. All stop under reduced motion.

## PathTag

`{ path: 'direct' | 'relayed' }`. Small dot + word; amber dot for Direct, hollow ring for Relayed. Lives in
the BeamLine foot. Changes are debounced 2 s (engine.md 7). No tooltip; the word is the explanation.

## Banner

`{ icon: 'screen' | 'alert'; text: string }`. Neutral `--b-surface-2` strip with an amber icon, shown only on
coarse pointers while sending or receiving (`role="status"`), and for warnings that are not errors.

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

- One `primary` per screen. Pill shape, 48px tall, 24px side padding, Figtree 600 16px.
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

`{ name: IconName; size?: 14 | 16 | 20 | 28 }`. Inline SVG from the path map, `aria-hidden="true"`,
`currentColor`.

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

- Panel head: title (Bricolage 700 20px) and meta at the end (`files.doneCount` or total size).
- Row: 56px min, icon (file; check in positive when done; alert in danger when failed) / name (one line,
  ellipsis) with optional path line (meta) or failure reason (danger, 13px) / size (mono, tabular, end-aligned).
  `active` adds a 3px track under name and size filling with `--p`.
- Rows separated by 1px `--b-line`, none above the first.
- More than `max` rows: render the first `max`, then a `.c-filelist__more` line "and {n} more". The sending
  view keeps the active row in the rendered window. (Virtualisation is not needed at this cap.)
- Names and paths in `<bdi translate="no">`; the `<li>` gets `aria-label` "{name}, {size}, {status}" so the
  ellipsis never hides information from screen readers.

## SizeBadge

Not a separate component: sizes render with `formatSize()` (copy.md 2) in a `.t-figure`/mono span.

## ShareCard and QRCode

ShareCard is the object column on the sharing screen: QR tile, the line "Or scan this…", and the full link
as wrapping mono text (`translate="no"`, selectable). The Copy and Share buttons live in the stage actions,
not in the card.

```ts
interface QRProps { value: string; label: string }   // label = copy send.share.qrLabel
```

- QR: light tile (`--b-text` background, `--b-bg` modules), 16px padding, `--b-radius-inner`, 208px (232px
  at ≥ 960px), error correction M, quiet zone 4 modules inside the tile. Generated as SVG with `uqr`
  (lazy-loaded). `role="img"` + `aria-label`.
- Share button only when `navigator.share` exists; it shares `{ url }` only (no title text that could leak
  into previews).

## CopyField

`{ value: string; label: string; buttonLabel: string }`. A pill field with the value in mono (ellipsis,
`direction: ltr`) and an inset primary or secondary button. Used for invite links (M2). Copy uses
`navigator.clipboard.writeText` and shows the toast; if the clipboard is unavailable, select the text and show
"Press Ctrl+C or ⌘C to copy".

## CodeEmoji

```ts
interface Props { symbols: string[]; names: string[]; size?: 'md' | 'sm' }   // 5 each, from spec/emoji.json
```

- A row of five 56px tiles (`--b-surface-2`, `--b-radius-inner`), emoji at 32px. `sm` is 44px / 24px.
- `role="list"` with `aria-label` joining the names ("Fox, cactus, bicycle, lemon, kite"); each tile
  `aria-hidden`.
- Shown in the sender's Allow dialog and on the receiver's waiting screen.

## AllowPrompt (Dialog)

```ts
interface Props { device: string; count: number; symbols: string[]; names: string[]; onallow: () => void; ondeny: () => void }
```

- Native `<dialog>` opened with `showModal()`, `role="alertdialog"`, `aria-labelledby` the title,
  `aria-describedby` the body. Contents: title "Allow {device}?", body, label "Their screen should show",
  CodeEmoji, hint, actions Deny (secondary) then Allow (primary).
- Initial focus goes to the **title** (`tabindex="-1"`), not to Allow: allowing a device must be a deliberate
  press, and Enter must not accept by accident. Esc = Deny.
- ≥ 600px: centred, max 480px, `--b-surface-3`, `--b-shadow-float`, 32px padding. < 600px: bottom sheet, full
  width, top corners rounded, safe-area padding, buttons in two equal columns.
- Scrim `--b-overlay`, `overscroll-behavior: contain`, body scroll locked.
- Motion: scrim fades in (`b-fade-in`, base); dialog `b-dialog-in` (base) or sheet `b-sheet-in` (reveal).

## Dialog (generic) and Sheet

Same shell as AllowPrompt for the cancel confirmation and invite revocation: title, one sentence, actions
(the safe action first, the consequential one as primary or danger). Initial focus on the safe action.

## StageHeader

```ts
interface Props { title: string; lead?: string; focusOnMount?: boolean }
```

The `<h1 class="t-stage" tabindex="-1">` and lead. On every flow state change the new heading receives focus
(frontend.md 5) without a ring. `text-wrap: balance`, max 14ch.

## ProgressFigure (percent) and Stats

```ts
interface Props { percent: number; doneBytes: number; totalBytes: number; bytesPerSec: number | null; secondsLeft: number | null; role: 's' | 'r' }
```

- Percent: `.c-percent`, mono 600, amber text, small `%` in `--b-text-2`. `aria-hidden` (the BeamLine
  progressbar is the accessible source).
- Stats: a `<dl>` of three pairs (Sent or Received / Speed / Time left), label meta, value mono 17px tabular.
  Values show "—" until 2 s of data.
- Update at most once per animation frame from a single rAF loop that reads the latest engine counters.

## ProgressRing

Not used. The BeamLine and the file row bar cover every progress need. (Listed so nobody adds one.)

## Toast

`{ text: string; icon?: 'check' }`. Bottom centre, pill, `--b-surface-3`, shadow, `role="status"`, visible
2.4 s, one at a time (a new toast replaces the old). Never carries an action.

## ErrorPanel

```ts
interface Props { heading: string; body: string }
```

Object column for errors with a Detail entry in copy.md: `--b-danger-tint` panel, danger alert icon + heading
in danger 600, body in `--b-text`. `role="alert"`. The screen's own headline and actions carry the error;
the panel adds the "what usually helps" detail.

## Notice layout (errors without detail, login, visitor, not found)

`.c-main--single`: one column, stage only. The BeamLine stays when the error belongs to a transfer (with
`track="error"`), and is omitted on login, visitor and not-found.

## Facts list

`{ items: { icon: IconName; title: string; body: string }[] }`. Up to three short facts, amber 20px icons
(no containers), title 600 + body `--b-text-2` 14px. Used on the receiver landing panel and the "where to
look" panel after a browser download.

## TextMessage

`{ body: string }`. `<pre>` in `--b-surface-2`, `--b-radius-inner`, `white-space: pre-wrap`,
`overflow-wrap: anywhere`, max-height 50vh with scroll, then a primary "Copy text". The text is rendered as
text (never HTML) and URLs in it are not auto-linked.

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
4. Finalising a large file: sub-text "Finalising…" under the headline while `close()` runs.
Nothing else. No skeletons, no shimmer, no spinners.

## LoginForm

Single field form in a panel: label "Passphrase", `type="password"`, `autocomplete="current-password"`,
`name="passphrase"`, paste allowed, then primary "Sign in" (busy "Signing in…"). Error: field gets
`aria-invalid="true"`, inline `.c-field__error` with the alert icon tied by `aria-describedby`, focus returns to
the field. 429: the rate_limited copy replaces the error line.

## InviteList (M2)

A `<table>` in a panel: For / Expires / Status / action. Headers 13px `--b-text-3` sentence case, 1px
`--b-line` row rules, expiry mono. Status "Not used" plain text, "Used" positive badge. Revoke is a ghost
compact button that opens the confirmation dialog. New invite: primary in the stage, opens a sheet with the
optional label field, then shows the invite link in a CopyField.

## Badge

`{ tone: 'positive' | 'danger'; icon?: IconName; text: string }`. 24px pill, tint background, same-hue text,
13px 600. Used for "Checked after saving" and "Used".
