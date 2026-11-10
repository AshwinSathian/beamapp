<script lang="ts">
  import Icon from './Icon.svelte';

  interface Props {
    icon: 'screen' | 'alert';
    text: string;
    always?: boolean;
  }
  let { icon, text, always = false }: Props = $props();
</script>

<div class="banner" class:always role="status">
  <span class="banner__icon"><Icon name={icon} /></span>
  <span>{text}</span>
</div>

<style>
  /* keepOpen shows on coarse pointers only; `always` (reconnecting) on every pointer. */
  .banner {
    display: none;
    max-width: calc(var(--b-content-max) + 2 * var(--b-margin));
    margin-inline: auto;
    width: calc(100% - 2 * var(--b-margin));
    grid-template-columns: var(--b-space-6) minmax(0, 1fr);
    gap: var(--b-space-3);
    align-items: center;
    padding: var(--b-space-3) var(--b-space-4);
    border-radius: var(--b-radius-inner);
    background: var(--b-surface-2);
    font-size: var(--b-fs-small);
    color: var(--b-text);
  }
  @media (pointer: coarse) {
    .banner {
      display: grid;
    }
  }
  .always {
    display: grid;
  }
  .banner__icon {
    display: inline-flex;
    color: var(--b-beam-text);
  }
</style>
