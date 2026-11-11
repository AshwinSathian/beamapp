<script lang="ts">
  // `percent` is 0..100; shown as an integer floor. `finalising` (additive, Q54) adds "Finalising…" underneath
  // while the last file's close() runs.
  interface Props {
    percent: number;
    finalising?: boolean;
  }
  let { percent, finalising = false }: Props = $props();
  const shown = $derived(Math.floor(Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 0))));
</script>

<!-- aria-hidden: the BeamLine progressbar is the accessible source. -->
<p class="percent" aria-hidden="true">{shown}<small>%</small></p>
{#if finalising}<p class="sub">Finalising…</p>{/if}

<style>
  .percent {
    margin: 0;
    font-family: var(--b-font-display);
    font-weight: var(--b-weight-figure-xl);
    font-size: var(--b-fs-figure-xl);
    line-height: 1;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    color: var(--b-beam-text);
  }
  .percent small {
    font-size: 0.45em;
    color: var(--b-text-2);
    margin-inline-start: 0.05em;
  }
  .sub {
    margin: calc(-1 * var(--b-space-3)) 0 0;
    font-size: var(--b-fs-small);
    color: var(--b-text-2);
  }
</style>
