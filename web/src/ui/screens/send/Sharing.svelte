<script lang="ts">
  import { onMount } from 'svelte';
  import AllowPrompt from '../../AllowPrompt.svelte';
  import Button from '../../Button.svelte';
  import Screen from '../../Screen.svelte';
  import ShareCard from '../../ShareCard.svelte';
  import StageHeader from '../../StageHeader.svelte';
  import { copyText } from '../../clipboard';
  import { formatCountdown } from '../../format';
  import emojiNames from '../../../../../spec/emoji-names.json';
  import emoji from '../../../../../spec/emoji.json';
  import type { SenderSession } from '../../../flows/sender.session.svelte';

  // send-sharing, and send-allow when the receiver has opened the link (screens.md 2): the share screen stays
  // underneath, the Allow prompt sits on top. The link is read from flow state and rendered, never logged.
  interface Props {
    session: SenderSession;
    touch: boolean;
    canShare: boolean;
  }
  let { session, touch, canShare }: Props = $props();

  const s = $derived(session.state);
  const link = $derived(s.slot?.link ?? '');
  const opened = $derived(s.phase === 'allowPrompt');

  let left = $state(0);
  // screens.md 2: a hidden page may have missed events; on becoming visible the state is re-read first, and only
  // then may the Allow dialog open, so the prompt never shows stale.
  let visibleSynced = $state(document.visibilityState === 'visible');
  onMount(() => {
    const tick = () => {
      left = Math.max(0, Math.round(((s.slot?.expiresAt ?? 0) - Date.now()) / 1000));
    };
    tick();
    const t = setInterval(tick, 1000);
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') {
        visibleSynced = false;
        return;
      }
      tick();
      queueMicrotask(() => {
        visibleSynced = true;
      });
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  });

  async function copy() {
    session.toast = (await copyText(link)) ? 'Link copied' : 'Press Ctrl+C or ⌘C to copy';
  }
  async function share() {
    try {
      await navigator.share({ url: link });
    } catch {
      // dismissed, or no sharing target: nothing to do
    }
  }

  // The five symbols and their spoken names (spec/emoji.json, spec/emoji-names.json), by index in the list.
  const symbols = $derived(s.peer?.sas ?? []);
  const names = $derived(symbols.map((g) => emojiNames[emoji.indexOf(g)] ?? ''));
</script>

<Screen>
  {#snippet stage()}
    <div class="head" data-reveal style:--i={0}>
      <StageHeader
        title="Send this link to the other device"
        lead="It works once. Send it, then come back here: you’ll need to allow them."
      />
    </div>
    <div class="actions" data-reveal style:--i={1}>
      {#if touch && canShare}
        <Button variant="primary" icon="share" onclick={() => void share()}>Share</Button>
        <Button variant="secondary" icon="copy" onclick={() => void copy()}>Copy link</Button>
      {:else}
        <Button variant="primary" icon="copy" onclick={() => void copy()}>Copy link</Button>
        {#if canShare}<Button variant="secondary" icon="share" onclick={() => void share()}>Share</Button
          >{/if}
      {/if}
      <Button
        variant="ghost"
        onclick={() => {
          session.dispatch({ type: 'cancel' });
        }}>Cancel</Button
      >
    </div>
    {#if s.phase === 'sharing'}
      <p class="expiry" data-reveal style:--i={2}>
        Stops working in <b>{formatCountdown(left)}</b> if no one opens it.
      </p>
    {/if}
  {/snippet}
  {#snippet object()}
    {#if opened}
      <div class="panel"><p class="t-meta">Link opened. Check the five symbols before you allow.</p></div>
    {:else}
      <ShareCard {link} scan="Or scan this with the other device’s camera." qrLabel="QR code for the link" />
    {/if}
  {/snippet}
</Screen>

<AllowPrompt
  open={opened && visibleSynced}
  device={s.peer?.label ?? ''}
  count={s.text !== null ? 0 : session.fileItems.length}
  {symbols}
  {names}
  onallow={() => {
    session.dispatch({ type: 'allow' });
  }}
  ondeny={() => {
    session.deny();
  }}
/>

<style>
  .head {
    display: grid;
    gap: var(--b-space-5);
  }
  .expiry {
    margin: 0;
    font-size: var(--b-fs-meta);
    color: var(--b-text-3);
  }
  .expiry b {
    font-family: var(--b-font-figure);
    font-weight: var(--b-weight-figure);
    font-variant-numeric: tabular-nums;
    color: var(--b-text-2);
  }
  .panel {
    display: grid;
    gap: var(--b-space-5);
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
