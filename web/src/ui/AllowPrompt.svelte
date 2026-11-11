<script lang="ts">
  import Dialog from './Dialog.svelte';
  import Button from './Button.svelte';
  import CodeEmoji from './CodeEmoji.svelte';
  import { formatCount } from './format';

  // copy.md send.allow.*, verbatim (copy.ts does not exist yet, Q53). Focus lands on the title, there is no
  // default button and Esc = Deny (Dialog). The device label comes from the other browser and can be faked, so
  // it is a meta line, never the title; the five symbols are the check. `count` 0 = a text note.
  // aria-describedby is the body sentence only.
  interface Props {
    device: string;
    count: number;
    symbols: string[];
    names: string[];
    onallow: () => void;
    ondeny: () => void;
    open?: boolean;
  }
  let { device, count, symbols, names, onallow, ondeny, open = true }: Props = $props();

  const bodyId = $props.id();
  const body = $derived(
    count === 0
      ? 'If they read out the same five symbols, allow them to receive your note.'
      : `If they read out the same five symbols, allow them to receive ${
          count === 1 ? '1 file' : `${formatCount(count)} files`
        }.`,
  );
</script>

<Dialog {open} title="Someone opened your link" describedby="{bodyId}-body" onescape={ondeny}>
  <p class="t-meta device">It says it’s <bdi translate="no">{device}</bdi></p>
  <p id="{bodyId}-body" class="t-body">{body}</p>
  <div class="field">
    <p class="t-label">Ask them which five symbols they see</p>
    <CodeEmoji {symbols} {names} />
    <p class="hint">Allow only if all five match. If you can’t check, deny and send a new link.</p>
  </div>
  {#snippet actions()}
    <Button variant="secondary" onclick={ondeny}>Deny</Button>
    <Button variant="primary" onclick={onallow}>Allow</Button>
  {/snippet}
</Dialog>

<style>
  .field {
    display: grid;
    gap: var(--b-space-2);
  }
  /* --b-text-3 on the dialog surface is 4.46:1 (axe, AA needs 4.5), so these two lines use --b-text-2 (Q56). */
  .hint,
  .device {
    color: var(--b-text-2);
  }
  .hint {
    font-size: var(--b-fs-meta);
  }
</style>
