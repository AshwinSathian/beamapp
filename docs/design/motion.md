# Motion

Status: locked. The language comes from the ChatterMeter landing page (one-shot rises, a spring for things
that land, quick presses) and is applied to one idea: light travelling between two devices. Keyframes and
utilities live in `web/src/styles/motion.css`; durations and easings are tokens in `tokens.css`.

## 1. Tokens

| Token | Value | Used for |
|---|---|---|
| `--b-dur-instant` | 90ms | press feedback |
| `--b-dur-fast` | 160ms | hover colours, progress fill smoothing, toast out |
| `--b-dur-base` | 240ms | dialog in, scrim, toast in, stage label swaps |
| `--b-dur-reveal` | 480ms | screen parts rising, sheet in, arrival pulse |
| `--b-dur-beam` | 720ms | the beam drawing across |
| `--b-dur-loop` | 1600ms | one waiting cycle: the glint, or the reduced-motion node pulse (not zeroed under reduced motion) |
| `--b-dur-toast` | 2400ms | how long a toast stays (not motion; never zeroed) |
| `--b-ease-out` | cubic-bezier(0.2, 0.8, 0.2, 1) | everything that enters or moves |
| `--b-ease-spring` | cubic-bezier(0.34, 1.56, 0.64, 1) | things that land: the object column's rise, drop disc, arrival pulse |
| `--b-ease-linear` | linear | progress fill between frames |
| `--b-stagger` | 70ms | delay between rising parts |
| `--b-rise` | 24px | rise distance |

Under `prefers-reduced-motion: reduce` every motion duration token is 0 and `--b-rise` is 0, so the same CSS
renders instantly; travelling loops stop (motion.css bottom). `--b-dur-loop` stays: it drives the one
opacity-only cue (the far node breathing), which is not vestibular motion.

## 2. Transitions, one by one

| Moment | What moves | How | Reduced motion |
|---|---|---|---|
| Screen or flow-state change | stage parts (headline, lead, actions, object) | `[data-reveal]` with `style:--i={n}`: opacity 0→1 and translateY 24→0, `--b-dur-reveal`, ease-out, 70ms stagger, once per state. The object column uses `data-reveal="object"`: the same rise with `--b-ease-spring` (it lands, like ChatterMeter's rising objects) | appear at once |
| Same state re-render (progress, counts) | nothing rises again | key the reveal on the flow state, not on data | — |
| Beam arrival | the track fill | `b-beam-draw`: scaleX 0→1 from the sender side, `--b-dur-beam`, **only when the BeamLine mounts** in rest-with-fill, done or error without having shown `fill` (components.md draw rule). `fill → done` never redraws | full at once |
| Waiting | a 12%-wide neutral (`--b-text-3`) glint on the track | `b-glint`: translateX across the measured track width, `--b-dur-loop`, fades at both ends | glint hidden; far node `b-wait-pulse` (opacity 1 ↔ 0.4, `--b-dur-loop`, ease-in-out) |
| Progress | track fill and active row bar | `transform: scaleX(p)` with a `--b-dur-fast` linear transition; value updated once per animation frame | jumps per frame (no transition) |
| Stage label change | text swap | none: the label changes in place; nothing announces it (the focused headline does) | — |
| Path tag change (Direct ↔ Relayed) | dot and word | swap in place after a 2 s debounce; no animation | — |
| Done | far node | `b-arrive`: scale 1→1.8→1, spring, `--b-dur-reveal`, once; track already full | node turns amber, no pulse |
| Drag over | drop zone fill and ring, disc lifts 4px and turns amber | colours `--b-dur-fast` ease-out; disc transform `--b-dur-base` spring | colours change at once |
| Button hover | lift -2px | `--b-dur-instant`, hover-capable pointers only | none |
| Button press | translateY(1px) scale(.99) | `--b-dur-instant` | none |
| Dialog open | scrim fades, dialog rises 12px + scales from .98 | `b-fade-in`, `b-dialog-in`, `--b-dur-base` | at once |
| Sheet open (< 600px) | sheet slides up from below | `b-sheet-in`, `--b-dur-reveal`, ease-out | at once |
| Dialog close | backdrop and dialog fade out before leaving the top layer | `--b-dur-fast` opacity with `overlay` / `display` `allow-discrete` transitions (proto.css `.c-dialog`); open uses `@starting-style` | at once |
| Toast | rises 12px and fades in; fades out after `--b-dur-toast` | `b-dialog-in` in, opacity `--b-dur-fast` out | appears and disappears without travel |
| Errors | nothing shakes or flashes | the error screen rises like any state change | — |
| Reconnecting | the fill holds where it is; nothing travels; the stage label and the banner say what is happening | none | — |

There is no celebratory animation. The done moment is the beam completing and one pulse.

## 3. Performance rules

- Animate `transform` and `opacity` only. Never animate width, height, top, left or colour of large areas
  during a transfer.
- One `requestAnimationFrame` loop drives every live number and bar; it reads the latest counters the worker
  posted and writes them once. No layout reads inside the loop.
- The track width for the glint comes from a `ResizeObserver` (stored in `--track-w`), never from per-frame
  measurement.
- Long tasks over 50 ms on the main thread: at most one per 10 s while transferring (product budget).
- `will-change` is not set globally; add it only to the live track fill while `fill` is active.
- Animations never block input: every element is interactive during its entrance.
