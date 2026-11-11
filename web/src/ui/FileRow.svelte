<script lang="ts">
  import Icon from './Icon.svelte';
  import SizeBadge from './SizeBadge.svelte';
  import { formatSize } from './format';
  import { percentFloor } from './figures';
  import { rowLabel, splitName, type FileRowData } from './fileList';

  let { row }: { row: FileRowData } = $props();
  const parts = $derived(splitName(row.name));
  const label = $derived(
    rowLabel(row, formatSize(row.size)) +
      (row.status === 'active' ? `, ${percentFloor(row.progress ?? 0)}%` : ''),
  );
  const icon = $derived(row.status === 'done' ? 'check' : row.status === 'failed' ? 'alert' : 'file');
</script>

<!-- The label carries the whole name, so the stem's ellipsis never hides information from screen readers. -->
<li class="row {row.status}" aria-label={label}>
  <span class="icon"><Icon name={icon} /></span>
  <span class="text">
    <span class="name"
      ><bdi class="fname" translate="no"
        ><span class="stem">{parts.stem}</span>{#if parts.ext}<span class="ext">{parts.ext}</span>{/if}</bdi
      ></span
    >
    {#if row.status === 'failed' && row.reason}
      <span class="reason">{row.reason}</span>
    {:else if row.path || row.note}
      <span class="sub"
        >{#if row.path}<span class="path"><bdi translate="no">{row.path}</bdi></span>{/if}{#if row.note}<span
            class="note">{row.note}</span
          >{/if}</span
      >
    {/if}
  </span>
  <SizeBadge bytes={row.size} />
  {#if row.status === 'active'}
    <span class="bar" aria-hidden="true"><i style:--p={Math.min(1, Math.max(0, row.progress ?? 0))}></i></span
    >
  {/if}
</li>

<style>
  .row {
    display: grid;
    grid-template-columns: var(--b-space-6) minmax(0, 1fr) auto;
    align-items: center;
    column-gap: var(--b-space-3);
    min-height: 56px;
    padding: var(--b-space-2) 0;
    border-top: 1px solid var(--b-line);
  }
  .row:first-child {
    border-top: 0;
  }
  .icon {
    display: inline-flex;
    color: var(--b-text-3);
  }
  .done .icon {
    color: var(--b-positive);
  }
  .failed .icon {
    color: var(--b-danger);
  }
  .text {
    display: grid;
    min-width: 0;
  }
  .name {
    display: flex;
    min-width: 0;
    font-size: var(--b-fs-ui);
    color: var(--b-text);
    white-space: nowrap;
  }
  .queued .name {
    color: var(--b-text-3);
  }
  /* The stem ellipsises, the extension never shrinks ("Apartment contract si….pdf"). */
  .fname {
    display: flex;
    min-width: 0;
  }
  .stem {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ext {
    flex: none;
  }
  .sub {
    display: flex;
    gap: var(--b-space-2);
    min-width: 0;
  }
  .path,
  .note,
  .reason {
    font-size: var(--b-fs-meta);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .path {
    color: var(--b-text-3);
  }
  .note {
    flex: none;
    color: var(--b-positive);
  }
  .reason {
    color: var(--b-danger);
  }
  .bar {
    grid-column: 2 / 4;
    height: 3px;
    margin-top: var(--b-space-2);
    border-radius: var(--b-radius-pill);
    background: var(--b-line);
    overflow: hidden;
  }
  /* RTL: the fill leaves the sender's side, like the BeamLine. */
  :global([dir='rtl']) .bar {
    scale: -1 1;
  }
  .bar i {
    display: block;
    height: 100%;
    background: var(--b-beam);
    transform-origin: left center;
    transform: scaleX(var(--p, 0));
  }
</style>
