<script lang="ts">
  import Button from '../../Button.svelte';
  import Facts from '../../Facts.svelte';
  import Screen from '../../Screen.svelte';
  import StageHeader from '../../StageHeader.svelte';
  import type { ReceiverSession } from '../../../flows/receiver.session.svelte';

  // recv-landing (landing, claiming; screens.md 3). Nothing touches the network until Receive is pressed: a link
  // previewer must not claim the slot. The host is the trust cue; no owner name is shown.
  interface Props {
    session: ReceiverSession;
  }
  let { session }: Props = $props();
  const busy = $derived(session.state.phase === 'claiming');
</script>

{#snippet stage()}
  <div class="head" data-reveal style:--i={0}>
    <StageHeader
      title="Someone is sending you files"
      lead="They go straight from their device to this one. You’ll see what’s coming before anything is saved."
    />
    <p class="host">Files sent to you through <bdi translate="no">{location.host}</bdi></p>
  </div>
  <div class="actions" data-reveal style:--i={1}>
    <Button
      variant="primary"
      icon="download"
      {busy}
      onclick={() => {
        session.receive();
      }}>{busy ? 'Opening…' : 'Receive'}</Button
    >
  </div>
{/snippet}
{#snippet object()}
  <Facts
    panel
    items={[
      { icon: 'link', title: 'This link works once', body: 'After you open it, no one else can use it.' },
      {
        icon: 'lock',
        title: 'Nothing is stored online',
        body: 'The files never sit on a server, so both of you need to stay on the page.',
      },
      {
        icon: 'check',
        title: 'Every byte is checked',
        body: 'What arrives is exactly what was sent, or you’re told it isn’t.',
      },
    ]}
  />
{/snippet}

<Screen {stage} {object} />

<style>
  .head {
    display: grid;
    gap: var(--b-space-5);
  }
  .host {
    margin: 0;
    font-size: var(--b-fs-meta);
    color: var(--b-text-3);
  }
  .host bdi {
    font-family: var(--b-font-figure);
    color: var(--b-text-2);
  }
</style>
