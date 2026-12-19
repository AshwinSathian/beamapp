<script lang="ts">
  import { Router, type Route } from '../app/router';
  import { ReceiverSession } from '../flows/receiver.session.svelte';
  import { browserReceiverEnv } from '../flows/receiver.browser';
  import { SenderSession } from '../flows/sender.session.svelte';
  import { browserSenderEnv } from '../flows/sender.browser';
  import { deviceLabel } from '../app/deviceLabel';
  import { createApi } from '../net/api';
  import Shell from './Shell.svelte';
  import NotFound from './screens/NotFound.svelte';
  import ReceiveFrame from './screens/receive/ReceiveFrame.svelte';
  import SendFrame from './screens/send/SendFrame.svelte';

  // Test builds (VITE_BEAM_TEST=1) mount the component gallery at /?gallery (docs/testing.md 3). Production
  // builds drop the branch and the chunk.
  const gallery =
    import.meta.env.VITE_BEAM_TEST === '1' && new URLSearchParams(location.search).has('gallery')
      ? import('./gallery/Gallery.svelte')
      : null;

  // The Router is built first and synchronously: it strips the #K_link fragment before any fetch (Q59).
  const router = gallery
    ? null
    : new Router({
        location,
        history,
        onPopState: (cb) => {
          addEventListener('popstate', cb);
        },
      });
  let route = $state<Route>(router?.current ?? { name: 'notFound' });
  router?.onChange((r) => {
    route = r;
  });

  const api = createApi({ fetch: (u, i) => fetch(u, i) });
  const sender = new SenderSession(browserSenderEnv(api));
  // A sender who leaves the page says bye, so the slot is freed at once instead of holding one of the address's
  // open slots (slot.perIpMax, shared by everyone behind one NAT) until it times out.
  addEventListener('pagehide', () => {
    sender.leave();
  });
  // A receive link is read once at startup (the Router already stripped its #key). The session keeps the key in
  // memory only until the slot is claimed, then zero-fills it. Nothing touches the network before Receive (Q59).
  const first = router?.current;
  const receiver = first?.name === 'receive' ? new ReceiverSession(browserReceiverEnv(api, first)) : null;
  const receiverLabel = deviceLabel(navigator.userAgent);

  // Q57: a stray file drop on a screen without a DropZone must not make the browser open the file.
  function guardFiles(e: DragEvent) {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  }

  // Home is the sender journey for everyone (ADR-0013): no session, no sign-in, no network call until the user
  // picks something to send.
  const sending = $derived(!gallery && route.name === 'home');
</script>

<svelte:window ondragover={guardFiles} ondrop={guardFiles} />

{#if gallery}
  {#await gallery then m}
    <m.default />
  {/await}
{:else if receiver && route.name === 'receive'}
  <ReceiveFrame session={receiver} label={receiverLabel} />
{:else if sending}
  <SendFrame session={sender} />
{:else}
  <Shell>
    <NotFound />
  </Shell>
{/if}
