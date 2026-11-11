<script lang="ts">
  import { copyText } from './clipboard';

  // Pill field with the value in mono and an inset button. `message` is the page's Toast text (`bind:message`):
  // `copiedText` on success; when the clipboard is unavailable the value is selected and `fallbackText` shows.
  interface Props {
    value: string;
    label: string;
    buttonLabel: string;
    copiedText: string;
    fallbackText: string;
    message: string;
  }
  let { value, label, buttonLabel, copiedText, fallbackText, message = $bindable() }: Props = $props();

  let valueEl = $state<HTMLInputElement>();

  async function copy() {
    if (await copyText(value)) {
      message = copiedText;
      return;
    }
    valueEl?.focus();
    valueEl?.select();
    message = fallbackText;
  }
</script>

<div class="copy">
  <input class="value" readonly bind:this={valueEl} {value} aria-label={label} spellcheck="false" />
  <button type="button" class="btn" onclick={copy}>{buttonLabel}</button>
</div>

<style>
  .copy {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--b-space-2);
    padding: var(--b-space-1) var(--b-space-1) var(--b-space-1) var(--b-space-5);
    border-radius: var(--b-radius-pill);
    background: var(--b-surface-2);
    box-shadow: inset 0 0 0 1.5px var(--b-line-strong);
  }
  .value {
    font-family: var(--b-font-figure);
    font-size: var(--b-fs-small);
    letter-spacing: 0.02em;
    color: var(--b-text);
    min-width: 0;
    padding: 0;
    border: 0;
    background: transparent;
    text-overflow: ellipsis;
    direction: ltr;
  }
  .btn {
    min-height: var(--b-control-sm);
    padding: 0 var(--b-space-5);
    border: 0;
    border-radius: var(--b-radius-pill);
    background: var(--b-beam);
    color: var(--b-on-beam);
    font-size: var(--b-fs-small);
    font-weight: var(--b-weight-strong);
    transition: background-color var(--b-dur-fast) var(--b-ease-out);
  }
  .btn:hover {
    background: var(--b-beam-hover);
  }
  .btn:active {
    background: var(--b-beam-press);
  }
  @media (pointer: coarse) {
    .btn {
      min-height: var(--b-touch);
    }
  }
</style>
