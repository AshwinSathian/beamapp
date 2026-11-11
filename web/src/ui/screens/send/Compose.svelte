<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import Button from '../../Button.svelte';
  import Screen from '../../Screen.svelte';
  import StageHeader from '../../StageHeader.svelte';
  import TextComposer from '../../TextComposer.svelte';
  import { utf8Bytes } from '../../textSize';
  import { P } from '../../../engine/params';

  // send-text (screens.md 2): the note lives in this component until Create link; the session sees it then.
  interface Props {
    initial: string;
    busy: boolean;
    oncreate: (text: string) => void;
    onfiles: () => void;
  }
  let { initial, busy, oncreate, onfiles }: Props = $props();
  let value = $state(untrack(() => initial)); // the note is edited locally from here on
  let composer: { focus(): void } | undefined = $state();
  const over = $derived(utf8Bytes(value) > P.transfer.textMaxBytes);
  onMount(() => {
    composer?.focus(); // screens.md: focus goes to the textarea on entering this mode
  });
</script>

<Screen>
  {#snippet stage()}
    <div class="head" data-reveal style:--i={0}>
      <StageHeader
        focusOnMount={false}
        title="Send a note or a link"
        lead="Paste up to 32 KB, from an address to a long grocery list. It arrives as text the other person can copy."
      />
    </div>
    <div class="actions" data-reveal style:--i={1}>
      <Button
        variant="primary"
        icon="link"
        {busy}
        disabled={value.trim() === '' || over}
        onclick={() => {
          oncreate(value);
        }}>{busy ? 'Creating…' : 'Create link'}</Button
      >
      <Button variant="ghost" onclick={onfiles}>Send files instead</Button>
    </div>
  {/snippet}
  {#snippet object()}
    <div class="panel">
      <TextComposer bind:this={composer} bind:value maxBytes={P.transfer.textMaxBytes} />
    </div>
  {/snippet}
</Screen>

<style>
  .head {
    display: grid;
    gap: var(--b-space-5);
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
</style>
