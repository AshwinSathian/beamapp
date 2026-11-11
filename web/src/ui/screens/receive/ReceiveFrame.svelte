<script lang="ts">
  import Banner from '../../Banner.svelte';
  import BeamLine from '../../BeamLine.svelte';
  import Shell from '../../Shell.svelte';
  import type { ReceiverSession } from '../../../flows/receiver.session.svelte';
  import Receive from './Receive.svelte';
  import { bannerView, beamView } from './view';

  // The receive page: Shell (wordmark only, no owner actions) with the receiver's BeamLine and banner (screens.md 3)
  // around the receiver screens. session_expired and login_failed never happen here, so the BeamLine always shows.
  interface Props {
    session: ReceiverSession;
    label: string;
  }
  let { session, label }: Props = $props();

  const beam = $derived(
    beamView({
      state: session.state,
      label,
      figures: session.figures,
      reconnecting: session.reconnecting,
      appName: session.inAppName,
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
  <Receive {session} {label} />
</Shell>
