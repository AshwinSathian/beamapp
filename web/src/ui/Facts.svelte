<script lang="ts">
  import Icon from './Icon.svelte';
  import type { IconName } from './icons';

  interface Props {
    items: { icon: IconName; title: string; body: string }[];
    /** Wrap in the panel surface (receiver landing); off when the screen supplies its own panel. */
    panel?: boolean;
  }
  let { items, panel = false }: Props = $props();
</script>

<ul class="facts" class:panel role="list">
  {#each items as it (it.title)}
    <li>
      <span class="ic"><Icon name={it.icon} /></span>
      <span class="txt"><b>{it.title}</b><span>{it.body}</span></span>
    </li>
  {/each}
</ul>

<style>
  .facts {
    display: grid;
    gap: var(--b-space-5);
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .panel {
    padding: var(--b-space-6);
    border-radius: var(--b-radius);
    background: var(--b-surface-1);
  }
  @media (min-width: 960px) {
    .panel {
      padding: var(--b-space-8);
    }
  }
  li {
    display: grid;
    grid-template-columns: var(--b-space-6) minmax(0, 1fr);
    gap: var(--b-space-3);
    align-items: start;
  }
  .ic {
    display: inline-flex;
    margin-top: var(--b-space-1);
    color: var(--b-beam-text);
  }
  b {
    display: block;
    font-weight: var(--b-weight-strong);
    color: var(--b-text);
  }
  .txt span {
    color: var(--b-text-2);
    font-size: var(--b-fs-small);
  }
</style>
