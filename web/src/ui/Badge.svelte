<script lang="ts">
  import Icon from './Icon.svelte';
  import type { IconName } from './icons';

  interface Props {
    tone: 'positive' | 'danger';
    icon?: IconName;
    text: string;
  }
  let { tone, icon, text }: Props = $props();
</script>

<span class="badge badge--{tone}"
  >{#if icon}<Icon name={icon} size="sm" />{/if}{text}</span
>

<style>
  .badge {
    display: inline-flex;
    align-items: center;
    gap: var(--b-space-1);
    min-height: var(--b-space-6);
    padding: 0 var(--b-space-3);
    border-radius: var(--b-radius-pill);
    font-size: var(--b-fs-meta);
    font-weight: var(--b-weight-strong);
  }
  .badge--positive {
    background: var(--b-positive-tint);
    color: var(--b-positive);
  }
  .badge--danger {
    background: var(--b-danger-tint);
    color: var(--b-danger);
  }
</style>
