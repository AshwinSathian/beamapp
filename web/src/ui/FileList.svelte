<script lang="ts">
  import FileRow from './FileRow.svelte';
  import { earlierText, listWindow, moreText, type FileRowData } from './fileList';

  interface Props {
    title: string;
    meta?: string;
    /** Untrusted name shown after the title (a folder the user chose): isolated for bidi, wraps anywhere. */
    name?: string;
    rows: FileRowData[];
    /** Rows rendered at once. Longer lists show a slice (screens.md 5); the rest is counted, not mounted. */
    max?: number;
    /** `meta` is a total size (mono, like the row sizes) rather than words. */
    metaIsSize?: boolean;
  }
  let { title, meta = '', name = '', rows, max = 200, metaIsSize = false }: Props = $props();
  const id = $props.id();
  const win = $derived(listWindow(rows, max));
  const shown = $derived(rows.slice(win.start, win.end));
</script>

<section class="panel" aria-labelledby="{id}-h">
  <div class="head">
    <h2 id="{id}-h" class="title">
      {title}{#if name}<bdi>{name}</bdi>{/if}
    </h2>
    {#if meta}<span class={metaIsSize ? 'size' : 'words'}>{meta}</span>{/if}
  </div>
  {#if win.earlier > 0}<p class="note">{earlierText(win.earlier)}</p>{/if}
  <ul class="list" role="list">
    {#each shown as row (row.id)}
      <FileRow {row} />
    {/each}
  </ul>
  {#if win.more > 0}<p class="note note--end">{moreText(win.more)}</p>{/if}
</section>

<style>
  .panel {
    display: grid;
    gap: var(--b-space-5);
    align-content: start;
    padding: var(--b-space-6);
    border-radius: var(--b-radius);
    background: var(--b-surface-1);
  }
  @media (min-width: 960px) {
    .panel {
      padding: var(--b-space-8);
    }
  }
  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--b-space-4);
  }
  .title {
    margin: 0;
    font-family: var(--b-font-display);
    font-weight: var(--b-weight-display);
    font-size: var(--b-fs-panel);
    letter-spacing: var(--b-track-panel);
    text-wrap: balance;
    overflow-wrap: anywhere;
    min-inline-size: 0;
  }
  .size {
    font-family: var(--b-font-figure);
    font-size: var(--b-fs-small);
    font-variant-numeric: tabular-nums;
    color: var(--b-text-3);
  }
  .words {
    font-size: var(--b-fs-small);
    font-variant-numeric: tabular-nums;
    color: var(--b-text-3);
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
  }
  .note {
    margin: 0;
    font-size: var(--b-fs-small);
    color: var(--b-text-3);
  }
  .note--end {
    padding-top: var(--b-space-3);
    border-top: 1px solid var(--b-line);
  }
</style>
