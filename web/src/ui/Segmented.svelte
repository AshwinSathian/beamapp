<script lang="ts">
  // Segmented control (components.md: not used in v1, rules kept for M2). A group of toggle buttons rather than
  // a tablist: there are no tab panels, so `aria-pressed` is the honest semantics (Q58).
  interface Props {
    label: string;
    options: { value: string; label: string }[];
    value: string;
  }
  let { label, options, value = $bindable() }: Props = $props();
</script>

<div class="seg" role="group" aria-label={label}>
  {#each options as o (o.value)}
    <button type="button" aria-pressed={o.value === value} onclick={() => (value = o.value)}>{o.label}</button
    >
  {/each}
</div>

<style>
  .seg {
    display: inline-flex;
    justify-self: start;
    padding: var(--b-space-1);
    border-radius: var(--b-radius-pill);
    background: var(--b-surface-1);
  }
  button {
    min-height: var(--b-control-sm);
    padding: 0 var(--b-space-5);
    border: 0;
    border-radius: var(--b-radius-pill);
    background: transparent;
    color: var(--b-text-2);
    font-size: var(--b-fs-small);
    font-weight: var(--b-weight-strong);
  }
  button[aria-pressed='true'] {
    background: var(--b-surface-3);
    color: var(--b-text);
  }
  @media (pointer: coarse) {
    button {
      min-height: var(--b-touch);
    }
  }
</style>
