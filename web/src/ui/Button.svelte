<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons';

  interface Props {
    variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
    size?: 'md' | 'sm';
    icon?: IconName | undefined;
    busy?: boolean;
    disabled?: boolean;
    type?: 'button' | 'submit';
    href?: string;
    onclick?: (e: MouseEvent) => void;
    children: Snippet;
  }
  let {
    variant = 'secondary',
    size = 'md',
    icon,
    busy = false,
    disabled = false,
    type = 'button',
    href,
    onclick,
    children,
  }: Props = $props();

  // Busy keeps the button enabled-looking but inert (components.md Button). A disabled link has no
  // `disabled` attribute, so it is blocked here and marked aria-disabled.
  // Busy does not lock the width: the prototype (proto.css .c-btn) does not either; labels are meant to match.
  function click(e: MouseEvent) {
    if (busy || (href !== undefined && disabled)) e.preventDefault();
    else onclick?.(e);
  }
</script>

{#snippet inner()}
  {#if icon}<Icon name={icon} />{/if}
  {@render children()}
{/snippet}

<!-- `btn`, `btn--ghost` and `actions` are also global hooks for actions.css (the action-row layout). -->
{#if href !== undefined}
  <a
    class="btn btn--{variant} btn--{size}"
    {href}
    aria-busy={busy || undefined}
    aria-disabled={disabled || undefined}
    onclick={click}>{@render inner()}</a
  >
{:else}
  <button
    class="btn btn--{variant} btn--{size}"
    {type}
    {disabled}
    aria-busy={busy || undefined}
    onclick={click}
  >
    {@render inner()}
  </button>
{/if}

<style>
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--b-space-2);
    min-height: var(--b-control);
    padding: 0 var(--b-space-6);
    border: 0;
    border-radius: var(--b-radius-pill);
    font-size: var(--b-fs-ui);
    font-weight: var(--b-weight-strong);
    line-height: 1;
    text-decoration: none;
    white-space: nowrap;
    transition:
      transform var(--b-dur-instant) var(--b-ease-out),
      background-color var(--b-dur-fast) var(--b-ease-out),
      box-shadow var(--b-dur-fast) var(--b-ease-out),
      color var(--b-dur-fast) var(--b-ease-out);
  }

  /* Under 600px labels may wrap (200% zoom on a phone must not overflow). */
  @media (max-width: 599px) {
    .btn {
      white-space: normal;
      line-height: var(--b-lh-tight);
      padding-block: var(--b-space-2);
      text-align: center;
    }
  }

  @media (hover: hover) {
    .btn:hover:not(:disabled) {
      transform: translateY(-2px);
    }
  }

  .btn:active:not(:disabled) {
    transform: translateY(1px) scale(0.99);
  }

  .btn--primary {
    background: var(--b-beam);
    color: var(--b-on-beam);
  }
  .btn--primary:hover:not(:disabled) {
    background: var(--b-beam-hover);
  }
  .btn--primary:active:not(:disabled) {
    background: var(--b-beam-press);
  }

  .btn--secondary {
    background: transparent;
    color: var(--b-text);
    box-shadow: inset 0 0 0 1.5px var(--b-line-strong);
  }
  .btn--secondary:hover:not(:disabled) {
    box-shadow: inset 0 0 0 1.5px var(--b-text-2);
    background: var(--b-surface-2);
  }

  .btn--ghost {
    background: transparent;
    color: var(--b-text-2);
    padding: 0 var(--b-space-4);
  }
  .btn--ghost:hover:not(:disabled) {
    color: var(--b-text);
    background: var(--b-surface-2);
  }

  .btn--danger {
    background: transparent;
    color: var(--b-danger);
    box-shadow: inset 0 0 0 1.5px var(--b-danger);
  }

  .btn--sm {
    min-height: var(--b-control-sm);
    padding: 0 var(--b-space-4);
    font-size: var(--b-fs-small);
  }
  @media (pointer: coarse) {
    .btn--sm {
      min-height: var(--b-touch);
    }
  }

  .btn:disabled,
  .btn[aria-disabled='true'] {
    background: var(--b-surface-2);
    color: var(--b-text-disabled);
    box-shadow: none;
  }

  .btn[aria-disabled='true'] {
    transform: none !important;
  }

  .btn[aria-busy='true'] {
    cursor: progress;
  }

  @media (prefers-reduced-motion: reduce) {
    .btn:hover:not(:disabled),
    .btn:active:not(:disabled) {
      transform: none;
    }
  }
</style>
