<script lang="ts">
  import Banner from '../../Banner.svelte';
  import BeamLine from '../../BeamLine.svelte';
  import Shell from '../../Shell.svelte';
  import type { SenderSession } from '../../../flows/sender.session.svelte';
  import Send from './Send.svelte';
  import { bannerView, beamView } from './view';

  // The owner's home: Shell with the sender's BeamLine and banner (screens.md 2) around the sender screens.
  interface Props {
    session: SenderSession;
    onsignout: () => void;
    /** Session expired mid-send: sign in again, then come back to the review with the files. */
    onsignin: () => void;
  }
  let { session, onsignout, onsignin }: Props = $props();

  // session_expired has no BeamLine (screens.md 3).
  const beam = $derived(
    session.state.error === 'session_expired'
      ? null
      : beamView({
          state: session.state,
          files: session.fileItems.length,
          figures: session.figures,
          reconnecting: session.reconnecting,
        }),
  );
  const bn = $derived(bannerView(session.state, session.reconnecting));
</script>

<Shell owner {onsignout}>
  {#snippet beamline()}
    {#if beam}<BeamLine {...beam} />{/if}
  {/snippet}
  {#snippet banner()}
    {#if bn}<Banner icon={bn.icon} text={bn.text} always={bn.always} />{/if}
  {/snippet}
  <Send {session} {onsignin} />
</Shell>
