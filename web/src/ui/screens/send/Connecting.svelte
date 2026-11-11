<script lang="ts">
  import Button from '../../Button.svelte';
  import FileList from '../../FileList.svelte';
  import Screen from '../../Screen.svelte';
  import StageHeader from '../../StageHeader.svelte';
  import { senderRows } from '../../../flows/senderRows';
  import type { SenderSession } from '../../../flows/sender.session.svelte';
  import { formatSize } from '../../format';

  // send-connecting (connecting, offering): after 8 s the lead says it is still trying (copy send.connecting.slow).
  interface Props {
    session: SenderSession;
  }
  let { session }: Props = $props();
  const s = $derived(session.state);
  const files = $derived(session.fileItems);
  const rows = $derived(senderRows(files, s.phase, s.progress, []));
  const total = $derived(files.reduce((n, f) => n + f.size, 0));

  let slow = $state(false);
  // Only while connecting: in `offering` the receiver is reviewing, so the lead stays as it was (screens.md 2).
  $effect(() => {
    if (s.phase !== 'connecting') return;
    const t = setTimeout(() => {
      slow = true;
    }, 8000);
    return () => {
      clearTimeout(t);
    };
  });
</script>

{#snippet stage()}
  <div class="head" data-reveal style:--i={0}>
    <StageHeader
      title={'Connecting to {device}'}
      device={s.peer?.label ?? ''}
      lead={slow
        ? 'Still trying. Their network is making this harder than usual.'
        : 'Finding the fastest path between your devices. This usually takes a second or two.'}
    />
  </div>
  <div class="actions" data-reveal style:--i={1}>
    <Button
      variant="ghost"
      onclick={() => {
        session.dispatch({ type: 'cancel' });
      }}>Cancel</Button
    >
  </div>
{/snippet}
{#snippet object()}
  {#if rows.length}<FileList title="Files" meta={formatSize(total)} metaIsSize {rows} />{/if}
{/snippet}

<Screen {stage} object={rows.length > 0 ? object : undefined} />

<style>
  .head {
    display: grid;
    gap: var(--b-space-5);
  }
</style>
