<script lang="ts">
  import { onMount } from 'svelte';
  import FilePicker from '../../FilePicker.svelte';
  import Toast from '../../Toast.svelte';
  import type { Picked } from '../../dropEntries';
  import type { SenderSession } from '../../../flows/sender.session.svelte';
  import { detectEnv, readGlobals } from '../../../app/env';
  import Compose from './Compose.svelte';
  import Connecting from './Connecting.svelte';
  import Done from './Done.svelte';
  import Home from './Home.svelte';
  import Review from './Review.svelte';
  import SendError from './SendError.svelte';
  import Sending from './Sending.svelte';
  import Sharing from './Sharing.svelte';

  // The sender journey (screens.md 1 and 2): one screen per flow state, keyed so the new heading takes focus.
  // Components read session state and call session methods; the flow and deps do the network and the worker.
  interface Props {
    session: SenderSession;
    /** Session expired mid-send: sign in again, then come back to the review with the files. */
    onsignin: () => void;
  }
  let { session, onsignin }: Props = $props();

  const env = detectEnv(readGlobals());
  const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const s = $derived(session.state);
  let picker = $state<{ openFiles(): void; openFolder(): void }>();
  let composing = $state(false);

  // One key per screen: states that share a screen (sharing, handshaking, allowPrompt) keep their heading.
  const screen = $derived.by(() => {
    switch (s.phase) {
      case 'pick':
      case 'creating':
        return composing || s.text !== null ? 'compose' : s.items.length > 0 ? 'review' : 'home';
      case 'sharing':
      case 'handshaking':
      case 'allowPrompt':
        return 'sharing';
      case 'connecting':
      case 'offering':
        return 'connecting';
      case 'sending':
        return 'sending';
      case 'done':
      case 'partial':
        return 'done';
      case 'failed':
        return 'error';
      case 'cancelled':
        return 'cancelled';
    }
  });

  // Cancelled is transient: Stop returns to the start, Deny to the review (with a toast).
  $effect(() => {
    if (s.phase === 'cancelled') {
      composing = false;
      session.settleCancelled();
    }
  });
  // A finished or failed send leaves the compose mode behind.
  $effect(() => {
    if (s.phase === 'done' || s.phase === 'partial' || s.phase === 'failed') composing = false;
  });

  // Device labels are untrusted: isolate them from the surrounding text (Unicode FSI ... PDI).
  const FSI = String.fromCharCode(0x2068);
  const PDI = String.fromCharCode(0x2069);
  // The tab title calls the sender back while the Allow prompt waits (copy doc.title.*).
  $effect(() => {
    document.title =
      s.phase === 'allowPrompt' && s.peer ? `Allow ${FSI}${s.peer.label}${PDI}? · BeamApp` : 'BeamApp';
    return () => {
      document.title = 'BeamApp';
    };
  });

  // Desktop only: leaving mid-transfer stops it (copy leave.confirm; browsers show their own text).
  $effect(() => {
    if (env.mobile || !['connecting', 'offering', 'sending'].includes(s.phase)) return;
    const h = (e: BeforeUnloadEvent) => {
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

<FilePicker
  bind:this={picker}
  folder={!env.ios}
  onpick={(p: Picked[]) => {
    session.add(p);
  }}
/>

{#key screen}
  {#if screen === 'home'}
    <Home
      {session}
      ios={env.ios}
      onfiles={() => picker?.openFiles()}
      onfolder={() => picker?.openFolder()}
      ontext={() => {
        composing = true;
      }}
    />
  {:else if screen === 'compose'}
    <Compose
      initial={s.text ?? ''}
      busy={s.phase === 'creating'}
      oncreate={(text: string) => {
        session.setText(text);
        session.share();
      }}
      onfiles={() => {
        composing = false;
        session.clear();
      }}
    />
  {:else if screen === 'review'}
    <Review {session} busy={s.phase === 'creating'} onadd={() => picker?.openFiles()} />
  {:else if screen === 'sharing'}
    <Sharing {session} {touch} canShare={env.share} />
  {:else if screen === 'connecting'}
    <Connecting {session} />
  {:else if screen === 'sending'}
    <Sending {session} />
  {:else if screen === 'done'}
    <Done {session} />
  {:else if screen === 'error'}
    <SendError {session} {onsignin} />
  {/if}
{/key}

<Toast bind:text={session.toast} icon="check" />
