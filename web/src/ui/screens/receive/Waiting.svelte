<script lang="ts">
  import Button from '../../Button.svelte';
  import CodeEmoji from '../../CodeEmoji.svelte';
  import Screen from '../../Screen.svelte';
  import StageHeader from '../../StageHeader.svelte';
  import emojiNames from '../../../../../spec/emoji-names.json';
  import emoji from '../../../../../spec/emoji.json';
  import type { ReceiverSession } from '../../../flows/receiver.session.svelte';

  // recv-waiting-allow (handshaking, waitingAllow, connecting; screens.md 3). The five symbols appear once keys
  // exist; before that the lead reads "Connecting to the sender…". After 60 s in waitingAllow the lead says so.
  interface Props {
    session: ReceiverSession;
  }
  let { session }: Props = $props();
  const s = $derived(session.state);
  const symbols = $derived(s.peer?.sas ?? []);
  const names = $derived(symbols.map((g) => emojiNames[emoji.indexOf(g)] ?? ''));

  let still = $state(false);
  $effect(() => {
    if (s.phase !== 'waitingAllow') return;
    const t = setTimeout(() => {
      still = true;
    }, 60_000);
    return () => {
      clearTimeout(t);
    };
  });
  const lead = $derived(
    s.phase === 'connecting'
      ? 'Finding the quickest route between your devices. Usually a second or two.' // send.connecting.lead
      : s.phase === 'handshaking'
        ? 'Connecting to the sender…'
        : still
          ? 'Still waiting. Ask the sender to check their screen.'
          : 'The sender will ask which five symbols you see. Read them out exactly as shown.',
  );
</script>

<!-- Polite announcements: the symbols appearing and the 60 s swap (WCAG 4.1.3). -->
<p class="visually-hidden" role="status" aria-live="polite">
  {#if still}Still waiting. Ask the sender to check their screen.{:else if names.length > 0}Your five symbols: {names.join(
      ', ',
    )}.{/if}
</p>
{#snippet stage()}
  <div class="head" data-reveal style:--i={0}>
    <StageHeader title="Waiting for the sender to allow you" {lead} />
  </div>
  {#if symbols.length > 0}
    <div data-reveal style:--i={1}><CodeEmoji {symbols} {names} /></div>
  {/if}
  <div class="actions" data-reveal style:--i={2}>
    <Button
      variant="ghost"
      onclick={() => {
        session.cancel();
      }}>Cancel</Button
    >
  </div>
{/snippet}

<Screen {stage} />

<style>
  .head {
    display: grid;
    gap: var(--b-space-5);
  }
</style>
