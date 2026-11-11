<script lang="ts">
  import Icon from './Icon.svelte';
  import { textCount, utf8Bytes } from './textSize';

  // Labelled textarea with a live byte count (components.md TextComposer). Over the limit the hint becomes a
  // danger field error; the screen disables Create link with `utf8Bytes(value) > maxBytes` and shows that sentence
  // beside it. Spellcheck is off (autocorrect is spread because svelte's textarea type omits it): the note may be a password and browser spellcheck can send text off-device. Copy: send.text.label, send.text.count, send.text.tooLong (verbatim, Q53). The value is never logged.
  interface Props {
    value: string;
    maxBytes: number;
  }
  let { value = $bindable(), maxBytes }: Props = $props();

  const uid = $props.id();
  const used = $derived(utf8Bytes(value));
  const over = $derived(used > maxBytes);
  let el = $state<HTMLTextAreaElement>();

  /** Screens call this when entering text mode (screens.md: focus goes to the textarea). */
  export function focus() {
    el?.focus();
  }
</script>

<div class="field">
  <label for="{uid}-t">Text to send</label>
  <textarea
    id="{uid}-t"
    bind:this={el}
    bind:value
    aria-invalid={over || undefined}
    aria-describedby="{uid}-h"
    dir="auto"
    spellcheck="false"
    autocapitalize="off"
    {...{ autocorrect: 'off' }}></textarea>
  {#if over}
    <p id="{uid}-h" class="error">
      <Icon name="alert" size="md" />That’s over 32 KB. Send it as a file instead.
    </p>
  {:else}
    <p id="{uid}-h" class="hint">{textCount(used, maxBytes)}</p>
  {/if}
</div>

<style>
  .field {
    display: grid;
    gap: var(--b-space-2);
  }
  label {
    font-size: var(--b-fs-small);
    font-weight: var(--b-weight-strong);
    color: var(--b-text);
  }
  textarea {
    width: 100%;
    min-height: 200px;
    padding: var(--b-space-4) var(--b-space-5);
    border: 0;
    border-radius: var(--b-radius-inner);
    background: var(--b-surface-2);
    box-shadow: inset 0 0 0 1.5px var(--b-line-strong);
    color: var(--b-text);
    font-size: var(--b-fs-ui);
    line-height: var(--b-lh-body);
    resize: vertical;
    transition: box-shadow var(--b-dur-fast) var(--b-ease-out);
  }
  textarea:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 2px var(--b-beam);
  }
  textarea[aria-invalid='true'] {
    box-shadow: inset 0 0 0 2px var(--b-danger);
  }
  .hint {
    font-size: var(--b-fs-meta);
    color: var(--b-text-3);
    font-variant-numeric: tabular-nums;
  }
  .error {
    display: flex;
    gap: var(--b-space-2);
    align-items: center;
    font-size: var(--b-fs-small);
    color: var(--b-danger);
  }
</style>
