<script lang="ts">
  import Banner from '../../Banner.svelte';
  import BeamLine from '../../BeamLine.svelte';
  import Shell from '../../Shell.svelte';
  import type { SenderSession } from '../../../flows/sender.session.svelte';
  import Send from './Send.svelte';
  import { bannerView, beamView } from './view';

  // Home for everyone (ADR-0013): Shell with the sender's BeamLine and banner (screens.md 2) around the sender
  // screens.
  interface Props {
    session: SenderSession;
  }
  let { session }: Props = $props();

  const beam = $derived(
    beamView({
      state: session.state,
      files: session.fileItems.length,
      figures: session.figures,
      reconnecting: session.reconnecting,
    }),
  );
  const bn = $derived(bannerView(session.state, session.reconnecting));
</script>

<Shell>
  {#snippet beamline()}
    <BeamLine {...beam} />
  {/snippet}
  {#snippet banner()}
    {#if bn}<Banner icon={bn.icon} text={bn.text} always={bn.always} />{/if}
  {/snippet}
  <Send {session} />
</Shell>
