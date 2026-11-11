<script lang="ts">
  import { clamp01, percentFloor } from './figures';

  // components.md says "Not used" (Q54). Built because the plan lists it; nothing mounts it yet.
  interface Props {
    value: number; // 0..1
    label: string;
  }
  let { value, label }: Props = $props();
  const pct = $derived(percentFloor(value));
</script>

<svg
  class="ring"
  viewBox="0 0 28 28"
  role="progressbar"
  aria-label={label}
  aria-valuemin="0"
  aria-valuemax="100"
  aria-valuenow={pct}
>
  <circle class="ring__track" cx="14" cy="14" r="10" />
  <circle
    class="ring__fill"
    cx="14"
    cy="14"
    r="10"
    pathLength="100"
    stroke-dasharray="{clamp01(value) * 100} 100"
    transform="rotate(-90 14 14)"
  />
</svg>

<style>
  .ring {
    width: var(--b-icon-lg);
    height: var(--b-icon-lg);
    fill: none;
    stroke-width: var(--b-beam-live);
  }
  .ring__track {
    stroke: var(--b-line);
  }
  .ring__fill {
    stroke: var(--b-beam);
  }
</style>
