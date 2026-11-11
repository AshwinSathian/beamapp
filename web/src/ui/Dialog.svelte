<script lang="ts">
  import type { Snippet } from 'svelte';

  // Native <dialog> + showModal(). Esc never closes by itself: it calls `onescape`, the documented action
  // (Deny, or the safe choice); the owner of `open` decides. `onescape` MUST clear `open`: a browser-initiated close
  // (Chrome close-watcher) calls it while `open` is still true. Allow prompt: focus = title, no default button.
  // `describedby` = id of the element inside `children` that describes the dialog (none by default).
  // Confirmations: `focus="safe"` puts focus on the first action, which is always the safe one (components.md).
  interface Props {
    open: boolean;
    title: string;
    onescape: () => void;
    describedby?: string;
    focus?: 'title' | 'safe';
    children?: Snippet;
    actions: Snippet;
  }
  let { open, title, onescape, describedby, focus = 'title', children, actions }: Props = $props();

  const uid = $props.id();
  let el = $state<HTMLDialogElement>();
  let titleEl = $state<HTMLElement>();
  let actionsEl = $state<HTMLElement>();

  $effect(() => {
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      const safe = focus === 'safe' ? actionsEl?.querySelector<HTMLElement>('button, a[href]') : null;
      (safe ?? titleEl)?.focus();
    } else if (!open && el.open) {
      el.close();
    }
  });
</script>

<dialog
  bind:this={el}
  class="dialog"
  role="alertdialog"
  aria-labelledby="{uid}-t"
  aria-describedby={describedby}
  onclose={() => {
    if (open) onescape(); // closed by the browser (close watcher): keep the owner's state in step
  }}
  oncancel={(e) => {
    e.preventDefault();
    onescape();
  }}
>
  <h2 id="{uid}-t" class="dialog__title" tabindex="-1" bind:this={titleEl}>{title}</h2>
  {@render children?.()}
  <div class="actions" bind:this={actionsEl}>{@render actions()}</div>
</dialog>

<style>
  .dialog {
    width: min(480px, calc(100% - 2 * var(--b-margin)));
    max-width: none;
    margin: auto;
    border: 0;
    display: grid;
    gap: var(--b-space-5);
    padding: var(--b-space-8);
    border-radius: var(--b-radius);
    background: var(--b-surface-3);
    color: var(--b-text);
    box-shadow: var(--b-shadow-float);
    overscroll-behavior: contain;
    opacity: 1;
    transform: none;
    transition:
      opacity var(--b-dur-fast) var(--b-ease-out),
      transform var(--b-dur-base) var(--b-ease-out),
      overlay var(--b-dur-fast) allow-discrete,
      display var(--b-dur-fast) allow-discrete;
  }
  .dialog:not([open]) {
    display: none;
    opacity: 0;
  }
  @starting-style {
    .dialog[open] {
      opacity: 0;
      transform: translateY(12px) scale(0.98);
    }
  }
  .dialog::backdrop {
    background: var(--b-overlay);
    opacity: 1;
    transition:
      opacity var(--b-dur-base) var(--b-ease-out),
      overlay var(--b-dur-fast) allow-discrete,
      display var(--b-dur-fast) allow-discrete;
  }
  @starting-style {
    .dialog[open]::backdrop {
      opacity: 0;
    }
  }

  /* Phones: bottom sheet. */
  @media (max-width: 599px) {
    .dialog {
      width: 100%;
      margin: auto 0 0;
      border-radius: var(--b-radius) var(--b-radius) 0 0;
      padding: var(--b-space-6) var(--b-margin) calc(var(--b-space-6) + env(safe-area-inset-bottom));
      transition-duration: var(--b-dur-fast), var(--b-dur-reveal), var(--b-dur-fast), var(--b-dur-fast);
    }
    @starting-style {
      .dialog[open] {
        opacity: 1;
        transform: translateY(100%);
      }
    }
    .dialog :global(.actions) {
      grid-template-columns: 1fr 1fr;
    }
  }

  .dialog__title {
    font-family: var(--b-font-display);
    font-weight: var(--b-weight-display);
    font-size: var(--b-fs-title);
    line-height: var(--b-lh-title);
    letter-spacing: var(--b-track-title);
    text-wrap: balance;
  }
  .dialog :global(.actions) {
    justify-content: flex-end;
  }
</style>
