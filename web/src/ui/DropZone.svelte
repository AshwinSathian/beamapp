<script lang="ts">
  import Icon from './Icon.svelte';
  import { collectDropped, type Dropped } from './dropEntries';
  import { formatCount } from './format';

  // The whole window accepts drops while `state` is idle or error; the zone is the visible target and is
  // not focusable (the Choose buttons are the keyboard path). `state: 'over'` forces the over look (gallery).
  interface Props {
    state: 'idle' | 'over' | 'reading' | 'error';
    /** Items being read (`reading`), or items being dragged (`over`, set by the zone itself). */
    count?: number;
    /** Text for the `error` state (copy `send.drop.tooMany` etc.). */
    message?: string;
    /** Called synchronously inside the drop handler with the entries already collected (webkitGetAsEntry). */
    onfiles: (dropped: Dropped) => void;
  }
  let { state: mode, count = 0, message = '', onfiles }: Props = $props();

  let dragging = $state(false);
  let dragCount = $state(0);
  let depth = 0;
  const over = $derived(mode === 'over' || (dragging && (mode === 'idle' || mode === 'error')));
  const shownCount = $derived(mode === 'over' ? count : dragCount);

  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  function enter(e: DragEvent) {
    if (!hasFiles(e) || (mode !== 'idle' && mode !== 'error')) return;
    e.preventDefault();
    if (depth++ === 0) dragCount = e.dataTransfer?.items.length ?? 0;
    dragging = true;
  }
  function overEv(e: DragEvent) {
    if (!dragging) return;
    e.preventDefault(); // required, or the browser refuses the drop
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  }
  function leave() {
    if (dragging && --depth <= 0) end();
  }
  function end() {
    depth = 0;
    dragging = false;
  }
  function drop(e: DragEvent) {
    if (!dragging || !e.dataTransfer) return;
    e.preventDefault();
    const dropped = collectDropped(e.dataTransfer); // before any await: the items die with this event
    end();
    onfiles(dropped);
  }
  const n = (k: number) => `${formatCount(k)} ${k === 1 ? 'item' : 'items'}`;
  const title = $derived(
    over
      ? 'Let go to add them'
      : mode === 'reading'
        ? `Reading ${n(count)}…`
        : mode === 'error'
          ? message
          : 'Drop files or a folder',
  );
</script>

<svelte:window ondragenter={enter} ondragover={overEv} ondragleave={leave} ondrop={drop} ondragend={end} />

<div class="drop" class:over class:error={mode === 'error'} data-state={over ? 'over' : mode}>
  <span class="disc" aria-hidden="true">
    <Icon name={over ? 'plus' : mode === 'error' ? 'alert' : 'file'} size="lg" />
  </span>
  <!-- Count changes while reading are not announced one by one. -->
  <p class="title" aria-live={mode === 'reading' ? 'off' : 'polite'} aria-atomic="true">
    {title}
  </p>
  {#if over}
    {#if shownCount > 0}<p class="hint">{n(shownCount)}</p>{/if}
  {:else if mode === 'idle'}
    <p class="hint">Any size. Folders keep their structure.</p>
  {/if}
</div>

<style>
  .drop {
    display: grid;
    place-items: center;
    align-content: center;
    gap: var(--b-space-4);
    min-height: 360px;
    padding: var(--b-space-8);
    border-radius: var(--b-radius);
    background: var(--b-surface-1);
    box-shadow: inset 0 0 0 2px var(--b-line);
    text-align: center;
    color: var(--b-text-2);
    transition:
      background-color var(--b-dur-fast) var(--b-ease-out),
      box-shadow var(--b-dur-fast) var(--b-ease-out);
  }
  .disc {
    display: grid;
    place-items: center;
    width: 64px;
    height: 64px;
    border-radius: 50%;
    background: var(--b-surface-2);
    color: var(--b-text);
  }
  .error .disc {
    color: var(--b-danger);
  }
  .title {
    margin: 0;
    max-width: 24ch;
    font-family: var(--b-font-display);
    font-weight: var(--b-weight-display);
    font-size: var(--b-fs-title);
    letter-spacing: var(--b-track-title);
    color: var(--b-text);
  }
  .hint {
    margin: 0;
    font-size: var(--b-fs-small);
  }
  .over {
    background: var(--b-beam-tint);
    box-shadow: inset 0 0 0 2px var(--b-beam);
  }
  .over .disc {
    background: var(--b-beam);
    color: var(--b-on-beam);
    transform: translateY(-4px);
    transition: transform var(--b-dur-base) var(--b-ease-spring);
  }
  /* Phones have no drop target; the Choose buttons do the job. */
  @media (pointer: coarse) {
    .drop {
      display: none;
    }
  }
</style>
