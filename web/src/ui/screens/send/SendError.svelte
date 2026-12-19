<script lang="ts">
  import { onMount } from 'svelte';
  import Button from '../../Button.svelte';
  import ErrorPanel from '../../ErrorPanel.svelte';
  import Screen from '../../Screen.svelte';
  import StageHeader from '../../StageHeader.svelte';
  import { errorCopy, ACTION_LABELS, PEER_DECLINED, type ErrorAction } from '../../errors';
  import { formatCountdown } from '../../format';
  import { RATE_LIMIT_WAIT_S } from '../../../flows/owner.svelte';
  import type { SenderSession } from '../../../flows/sender.session.svelte';

  // Failed sender states (screens.md 2 "Sender errors"). Title, body, actions and detail come from the catalog
  // (errors.ts, copy.md 7); the BeamLine above shows the stage and the failed end. Each action is a flow call.
  interface Props {
    session: SenderSession;
    /** Session expired: sign in again, keeping the files (owner flow). */
    onsignin: () => void;
  }
  let { session, onsignin }: Props = $props();
  const code = $derived(session.state.error ?? 'unexpected');
  const c = $derived(session.declined ? { ...errorCopy(code, 's'), ...PEER_DECLINED } : errorCopy(code, 's'));

  // copy.md 7 rate_limited: Try again is enabled after 60 s and shows the countdown.
  let wait = $state(0);
  onMount(() => {
    if (code === 'rate_limited') wait = RATE_LIMIT_WAIT_S;
    const t = setInterval(() => {
      wait = Math.max(0, wait - 1);
    }, 1000);
    return () => {
      clearInterval(t);
    };
  });

  function run(id: ErrorAction) {
    switch (id) {
      case 'reload':
        location.reload();
        break;
      case 'signIn':
        onsignin();
        break;
      case 'startOver':
        session.startOver();
        break;
      default:
        session.again(); // try again, send again: the review, same files
    }
  }
  // The sender has no link to copy once the slot is gone; never leave the screen without a way forward.
  const primary = $derived(
    c.primary && c.primary.id !== 'copyLink'
      ? c.primary
      : { id: 'startOver' as const, label: ACTION_LABELS.startOver },
  );
  const secondary = $derived(c.secondary && c.secondary.id !== primary.id ? c.secondary : undefined);
</script>

{#snippet stage()}
  <div class="head" data-reveal style:--i={0}>
    <StageHeader title={c.title} lead={c.body} />
  </div>
  <div class="actions" data-reveal style:--i={1}>
    <Button
      variant="primary"
      icon={primary.id === 'tryAgain' || primary.id === 'sendAgain' ? 'retry' : undefined}
      disabled={wait > 0 && primary.id === 'tryAgain'}
      onclick={() => {
        run(primary.id);
      }}>{primary.label}{wait > 0 && primary.id === 'tryAgain' ? ` (${formatCountdown(wait)})` : ''}</Button
    >
    {#if secondary}
      <Button
        variant="ghost"
        onclick={() => {
          run(secondary.id);
        }}>{secondary.label}</Button
      >
    {/if}
  </div>
{/snippet}
{#snippet object()}
  {#if c.detail}<ErrorPanel heading={c.detail.heading} body={c.detail.body} />{/if}
{/snippet}

<Screen {stage} object={c.detail ? object : undefined} />

<style>
  .head {
    display: grid;
    gap: var(--b-space-5);
  }
</style>
