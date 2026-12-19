<script lang="ts">
  import { onMount } from 'svelte';
  import Toast from '../../Toast.svelte';
  import { leaveGuardOff } from '../../../app/navGuard';
  import { detectEnv, readGlobals } from '../../../app/env';
  import type { ReceiverSession } from '../../../flows/receiver.session.svelte';
  import Declined from './Declined.svelte';
  import Done from './Done.svelte';
  import Landing from './Landing.svelte';
  import ReceiveError from './ReceiveError.svelte';
  import Receiving from './Receiving.svelte';
  import Review from './Review.svelte';
  import Waiting from './Waiting.svelte';

  // The receiver journey (screens.md 1 and 3): one screen per flow state, keyed so the new heading takes focus.
  // Components read session state and call session methods; the flow and deps do the network, worker and sinks.
  interface Props {
    session: ReceiverSession;
    /** "{Browser} on {OS}" of this device. */
    label: string;
  }
  let { session, label }: Props = $props();

  const env = detectEnv(readGlobals());
  const browser = $derived(label.split(' on ')[0] ?? 'Your browser');
  const s = $derived(session.state);

  const screen = $derived.by(() => {
    switch (s.phase) {
      case 'landing':
      case 'claiming':
        return 'landing';
      case 'handshaking':
      case 'waitingAllow':
      case 'connecting':
        return 'waiting';
      case 'reviewing':
      case 'choosingDestination':
        return 'review';
      case 'receiving':
        return 'receiving';
      case 'done':
        return 'done';
      case 'failed':
        return 'error';
      case 'cancelled':
        // Files already saved (folder or per-file download) before the cancel: say what arrived, not "nothing".
        return s.doneFiles.length > 0 &&
          ['fsa-dir', 'fsa-file', 'blob'].includes(session.destination?.kind ?? '')
          ? 'done'
          : 'cancelled';
      case 'declined':
        return 'declined';
    }
  });

  // Desktop only: leaving mid-transfer stops it (copy leave.confirm; browsers show their own text).
  $effect(() => {
    const live = ['connecting', 'reviewing', 'choosingDestination', 'receiving'].includes(s.phase);
    if (env.mobile || !(live || session.holdsStaged)) return; // a staged file is lost with the tab (sinks.md 1b)
    const h = (e: BeforeUnloadEvent) => {
      if (leaveGuardOff()) return; // the download's own navigation (navGuard.ts)
      e.preventDefault();
    };
    addEventListener('beforeunload', h);
    return () => {
      removeEventListener('beforeunload', h);
    };
  });
  onMount(() => () => {
    session.toast = '';
  });
</script>

{#key s.phase === 'failed' ? `failed-${s.error}` : screen}
  {#if screen === 'landing'}
    <Landing {session} />
  {:else if screen === 'waiting'}
    <Waiting {session} />
  {:else if screen === 'review'}
    <Review {session} ios={env.ios} />
  {:else if screen === 'receiving'}
    <Receiving {session} />
  {:else if screen === 'done'}
    <Done {session} {browser} ios={env.ios} />
  {:else if screen === 'error'}
    <ReceiveError {session} {browser} ios={env.ios} android={env.android} />
  {:else}
    <Declined cancelled={screen === 'cancelled'} />
  {/if}
{/key}

<Toast bind:text={session.toast} icon="check" />
