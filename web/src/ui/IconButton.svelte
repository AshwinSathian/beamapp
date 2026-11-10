<script lang="ts">
  import Icon from './Icon.svelte';
  import type { IconName } from './icons';

  interface Props {
    icon: IconName;
    label: string;
    onclick: (e: MouseEvent) => void;
  }
  let { icon, label, onclick }: Props = $props();
</script>

<button class="iconbtn" type="button" aria-label={label} {onclick}><Icon name={icon} /></button>

<style>
  .iconbtn {
    display: inline-grid;
    place-items: center;
    width: var(--b-touch);
    height: var(--b-touch);
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--b-text-2);
    transition:
      background-color var(--b-dur-fast) var(--b-ease-out),
      color var(--b-dur-fast) var(--b-ease-out);
  }
  .iconbtn:hover {
    background: var(--b-surface-2);
    color: var(--b-text);
  }
</style>
