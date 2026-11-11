<script lang="ts">
  import Button from './Button.svelte';
  import { copyText } from './clipboard';

  // Received note (components.md TextMessage). Rendered as text only: `<pre>`, never HTML, no auto-linking.
  // `message` is the page's Toast text (`bind:message`), as in CopyField. The note is never logged.
  interface Props {
    body: string;
    /** Accessible name of the scrollable note (the screen passes recv.text.title). */
    label: string;
    buttonLabel: string;
    copiedText: string;
    fallbackText: string;
    message: string;
  }
  let { body, label, buttonLabel, copiedText, fallbackText, message = $bindable() }: Props = $props();

  let pre = $state<HTMLPreElement>();

  async function copy() {
    if (await copyText(body)) {
      message = copiedText;
      return;
    }
    const sel = getSelection();
    if (pre && sel) {
      sel.selectAllChildren(pre);
    }
    message = fallbackText;
  }
</script>

<div class="msg">
  <!-- Scrollable region: keyboard reachable (WCAG 2.1.1). -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <pre bind:this={pre} dir="auto" role="region" aria-label={label} tabindex="0">{body}</pre>
  <div class="actions"><Button variant="primary" icon="copy" onclick={copy}>{buttonLabel}</Button></div>
</div>

<style>
  .msg {
    display: grid;
    gap: var(--b-space-4);
  }
  pre {
    margin: 0;
    padding: var(--b-space-5);
    border-radius: var(--b-radius-inner);
    background: var(--b-surface-2);
    color: var(--b-text);
    font: inherit;
    line-height: var(--b-lh-body);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-height: 50vh;
    overflow: auto;
  }
  pre:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 2px var(--b-beam);
  }
  .msg :global(.actions) {
    margin-top: 0;
  }
</style>
