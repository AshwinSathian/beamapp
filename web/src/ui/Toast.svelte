<script lang="ts">
  import Icon from './Icon.svelte';
  import { cssMs } from './cssTime';

  // `text` empty = no toast. Callers `bind:text`: the toast clears it when it is gone, so showing the same
  // text again is a change and re-announces. A new text replaces the old one; it hides itself after
  // --b-dur-toast. `inline` (gallery only) keeps it in the flow and visible.
  interface Props {
    text: string;
    icon?: 'check';
    inline?: boolean;
  }
  let { text = $bindable(), icon, inline = false }: Props = $props();

  let phase = $state<'in' | 'out' | 'gone'>('gone');

  const ms = (token: string, fallback: number) =>
    cssMs(getComputedStyle(document.documentElement).getPropertyValue(token), fallback);

  $effect(() => {
    if (!text || inline) {
      phase = text ? 'in' : 'gone';
      return;
    }
    phase = 'in';
    let t2: ReturnType<typeof setTimeout>;
    const t1 = setTimeout(
      () => {
        phase = 'out';
        t2 = setTimeout(
          () => {
            phase = 'gone';
            text = '';
          },
          ms('--b-dur-fast', 160),
        );
      },
      ms('--b-dur-toast', 2400),
    );
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  });
</script>

<!-- The status container is always in the DOM so screen readers announce every change (components.md Toast). -->
<div role="status" class="region" class:inline>
  {#if text && phase !== 'gone'}
    <div class="toast" class:out={phase === 'out'}>
      {#if icon}<span class="toast__icon"><Icon name={icon} /></span>{/if}
      <span>{text}</span>
    </div>
  {/if}
</div>

<style>
  .toast {
    position: fixed;
    inset-inline: 0;
    bottom: calc(var(--b-space-6) + env(safe-area-inset-bottom));
    z-index: var(--b-z-toast);
    margin-inline: auto;
    width: max-content;
    max-width: calc(100% - 2 * var(--b-margin));
    display: inline-flex;
    align-items: center;
    gap: var(--b-space-2);
    padding: var(--b-space-3) var(--b-space-5);
    border-radius: var(--b-radius-pill);
    background: var(--b-surface-3);
    box-shadow: var(--b-shadow-float);
    font-size: var(--b-fs-small);
    font-weight: var(--b-weight-strong);
    animation: b-dialog-in var(--b-dur-base) var(--b-ease-out) backwards;
    transition: opacity var(--b-dur-fast) var(--b-ease-out);
  }
  .out {
    opacity: 0;
  }
  .inline .toast {
    position: static;
    margin-inline: 0;
    max-width: none;
    white-space: nowrap;
  }
  .toast__icon {
    display: inline-flex;
    color: var(--b-positive);
  }
</style>
