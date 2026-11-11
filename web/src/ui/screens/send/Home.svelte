<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity';
  import Button from '../../Button.svelte';
  import DropZone from '../../DropZone.svelte';
  import StageHeader from '../../StageHeader.svelte';
  import Screen from '../../Screen.svelte';
  import type { Dropped } from '../../dropEntries';
  import type { SenderSession } from '../../../flows/sender.session.svelte';

  // send-home (screens.md 2): pick files, a folder or text. The drop is accepted anywhere on the page (DropZone
  // listens on the window); the zone itself is shown from 960px with a fine pointer only.
  interface Props {
    session: SenderSession;
    ios: boolean;
    onfiles: () => void;
    onfolder: () => void;
    ontext: () => void;
  }
  let { session, ios, onfiles, onfolder, ontext }: Props = $props();
  const zone = new MediaQuery('(min-width: 960px) and (pointer: fine)');
  const mode = $derived(session.reading !== null ? 'reading' : session.tooMany ? 'error' : 'idle');
</script>

<Screen hideObject={!zone.current}>
  {#snippet stage()}
    <div class="head" data-reveal style:--i={0}>
      <StageHeader
        title="Send files straight to another device"
        lead="Pick what to send and you get a one-time link. Nothing is stored on a server, so keep this page open until it’s done."
      />
    </div>
    <div class="actions" data-reveal style:--i={1}>
      <Button variant="primary" icon="file" onclick={onfiles}>Choose files</Button>
      {#if !ios}<Button variant="secondary" icon="folder" onclick={onfolder}>Choose a folder</Button>{/if}
      <Button variant="ghost" icon="text" onclick={ontext}>Send text</Button>
    </div>
    {#if ios}
      <p class="t-meta" data-reveal style:--i={2}>
        Choose from Files to send originals. Photos may be converted.
      </p>
    {/if}
  {/snippet}
  {#snippet object()}
    <DropZone
      state={mode}
      count={session.reading ?? 0}
      message="That’s more than 100,000 items. Send a smaller folder, or zip it first."
      onfiles={(d: Dropped) => void session.drop(d)}
    />
  {/snippet}
</Screen>

<style>
  .head {
    display: grid;
    gap: var(--b-space-5);
  }
</style>
