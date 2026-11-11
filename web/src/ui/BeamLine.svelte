<script lang="ts">
  import { untrack } from 'svelte';
  import PathTag from './PathTag.svelte';
  import { announceBucket, clamp01, percentFloor } from './figures';
  import { rafLatch } from './rafLatch';

  type Node = 'beam' | 'present' | 'empty' | 'error';
  interface End {
    name: string;
    state: string;
    node: Node;
  }
  interface Props {
    from: End;
    to: End;
    track: 'rest' | 'glint' | 'fill' | 'done' | 'error';
    progress?: number; // 0..1, used by rest, fill and error
    stage?: { text: string; tone: 'beam' | 'quiet' | 'error' };
    path?: 'direct' | 'relayed';
    announce?: string; // screen reader text; surfaced only when progress crosses a 10% boundary
    valuetext?: string; // progressbar aria-valuetext
  }
  let { from, to, track, progress = 0, stage, path, announce, valuetext }: Props = $props();

  const target = $derived(track === 'done' ? 1 : track === 'glint' ? 0 : clamp01(progress));

  // Fill: scaleX only, written at most once per animation frame (motion.md 3). First paint is immediate.
  let shown = $state(untrack(() => target));
  const latch = rafLatch<number>((v) => (shown = v));
  $effect(() => {
    latch.push(target);
  });
  $effect(() => () => {
    latch.cancel();
  });

  // Draw rule (components.md): only on mount in rest-with-fill, done or error, and never once this instance
  // has shown `fill`; fill -> done never redraws, the far node pulses instead.
  const drawOnMount = untrack(
    () => track === 'done' || track === 'error' || (track === 'rest' && clamp01(progress) > 0),
  );
  let hasFilled = $state(untrack(() => track === 'fill'));
  $effect.pre(() => {
    if (track === 'fill') hasFilled = true;
  });
  const draw = $derived(drawOnMount && !hasFilled);

  // Live region: text updates only when a 10% boundary is crossed during fill.
  let announced = $state('');
  const bucket = $derived(track === 'fill' ? announceBucket(progress) : 0);
  $effect(() => {
    const b = bucket;
    untrack(() => (announced = b > 0 ? (announce ?? '') : ''));
  });

  // The glint travels the measured track width (ResizeObserver, only while it is shown).
  let trackEl = $state<HTMLElement>();
  let trackW = $state<number>();
  $effect(() => {
    if (track !== 'glint' || !trackEl) return;
    const ro = new ResizeObserver((entries) => (trackW = entries[0]?.contentRect.width));
    ro.observe(trackEl);
    return () => {
      ro.disconnect();
    };
  });
</script>

<div class="beamline" role="group" aria-label="Connection">
  <div class="head">
    <span class="who">
      <span class="name">{from.name}</span><span class="state">{from.state}</span>
    </span>
    <span class="who to">
      <span class="name">{to.name}</span><span class="state">{to.state}</span>
    </span>
  </div>

  <span class="node node--{from.node} nfrom" aria-hidden="true"></span>

  <div
    bind:this={trackEl}
    class="track"
    class:thin={track === 'rest' || track === 'glint' || track === 'error'}
    class:error={track === 'error'}
    role={track === 'fill' ? 'progressbar' : undefined}
    aria-label={track === 'fill' ? 'Transfer progress' : undefined}
    aria-valuemin={track === 'fill' ? 0 : undefined}
    aria-valuemax={track === 'fill' ? 100 : undefined}
    aria-valuenow={track === 'fill' ? percentFloor(shown) : undefined}
    aria-valuetext={track === 'fill' ? (valuetext ?? `${percentFloor(shown)}%`) : undefined}
    style:--track-w={track === 'glint' && trackW !== undefined ? `${trackW}px` : undefined}
  >
    {#if track === 'glint'}
      <span class="glint b-glint"></span>
    {:else}
      <span class="fill" class:live={track === 'fill'} class:b-beam-draw={draw} style:--p={shown}></span>
    {/if}
  </div>

  <span
    class="node node--{to.node} nto"
    class:b-arrive={track === 'done' && hasFilled}
    class:b-wait-pulse={track === 'glint'}
    aria-hidden="true"
  ></span>

  <div class="foot">
    <!-- Plain text, no aria-live: the focused headline already announces the state. -->
    {#if stage}<p class="stage stage--{stage.tone}">{stage.text}</p>{/if}
    {#if path}<PathTag {path} />{/if}
  </div>

  <div class="visually-hidden" aria-live="polite" aria-atomic="true">{announced}</div>
</div>

<style>
  .beamline {
    max-width: calc(var(--b-content-max) + 2 * var(--b-margin));
    width: 100%;
    margin-inline: auto;
    padding: var(--b-space-8) var(--b-margin) var(--b-space-4);
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-areas:
      'head head head'
      'nfrom track nto'
      'foot foot foot';
    align-items: center;
    column-gap: var(--b-space-3);
    row-gap: var(--b-space-3);
  }
  .head {
    grid-area: head;
    display: flex;
    justify-content: space-between;
    align-items: end;
    gap: var(--b-space-4);
    min-width: 0;
  }
  .who {
    display: grid;
    flex: 1 1 0;
    min-width: 0;
  }
  .to {
    justify-items: end;
    text-align: end;
  }
  .name {
    font-size: var(--b-fs-small);
    font-weight: var(--b-weight-strong);
    color: var(--b-text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: min(24ch, 100%);
  }
  .state {
    font-size: var(--b-fs-meta);
    color: var(--b-text-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: min(28ch, 100%);
  }
  .nfrom {
    grid-area: nfrom;
  }
  .nto {
    grid-area: nto;
  }
  .foot {
    grid-area: foot;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: var(--b-space-4);
    min-height: var(--b-space-5);
  }

  .node {
    width: var(--b-node);
    height: var(--b-node);
    border-radius: 50%;
    flex: none;
    background: var(--b-beam);
  }
  .node--empty {
    background: transparent;
    box-shadow: inset 0 0 0 2px var(--b-line-strong);
  }
  .node--present {
    background: var(--b-text);
  }
  .node--error {
    background: transparent;
    box-shadow: inset 0 0 0 2px var(--b-danger);
  }

  .track {
    grid-area: track;
    position: relative;
    height: var(--b-beam-live);
    display: flex;
    align-items: center;
    overflow: hidden;
    border-radius: var(--b-radius-pill);
    --track-w: 100%;
  }
  /* RTL: mirror the whole track so fill, glint and draw all leave the sender's side. */
  :global([dir='rtl']) .track {
    scale: -1 1;
  }
  .track::before {
    content: '';
    position: absolute;
    inset-inline: 0;
    height: var(--b-beam-track);
    border-radius: var(--b-radius-pill);
    background: var(--b-line);
  }
  .error::before {
    background: var(--b-danger-tint);
  }
  .fill {
    position: absolute;
    inset: 0;
    border-radius: var(--b-radius-pill);
    background: var(--b-beam);
    transform-origin: left center;
    transform: scaleX(var(--p, 0));
    /* A short linear ease smooths 60 Hz steps; the duration token is 0 under reduced motion. */
    transition: transform var(--b-dur-fast) var(--b-ease-linear);
  }
  .thin .fill {
    height: var(--b-beam-track);
    top: calc(50% - var(--b-beam-track) / 2);
  }
  .live {
    will-change: transform;
  }
  .glint {
    position: absolute;
    inset-inline-start: 0;
    width: 12%;
    height: var(--b-beam-track);
    border-radius: var(--b-radius-pill);
    background: var(--b-text-3); /* neutral: amber on the track means bytes moved */
  }

  .stage {
    margin: 0;
    display: inline-flex;
    align-items: center;
    gap: var(--b-space-2);
    font-size: var(--b-fs-small);
    font-weight: var(--b-weight-strong);
    color: var(--b-beam-text);
  }
  .stage--quiet {
    color: var(--b-text-2);
  }
  .stage--error {
    color: var(--b-danger);
  }
</style>
