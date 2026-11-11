<script lang="ts">
  import { formatSize } from './format';

  let { bytes }: { bytes: number } = $props();
</script>

<span class="size">{formatSize(bytes)}</span>

<style>
  .size {
    font-family: var(--b-font-figure);
    font-size: var(--b-fs-small);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    color: var(--b-text-2);
    text-align: end;
  }
</style>
