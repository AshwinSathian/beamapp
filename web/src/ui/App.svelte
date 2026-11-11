<script lang="ts">
  import { onDestroy } from 'svelte';
  import { Router, type Route } from '../app/router';
  import { OwnerFlow } from '../flows/owner.svelte';
  import { ReceiverSession } from '../flows/receiver.session.svelte';
  import { browserReceiverEnv } from '../flows/receiver.browser';
  import { SenderSession } from '../flows/sender.session.svelte';
  import { browserSenderEnv } from '../flows/sender.browser';
  import { deviceLabel } from '../app/deviceLabel';
  import { createApi } from '../net/api';
  import Shell from './Shell.svelte';
  import Failed from './screens/Failed.svelte';
  import Login from './screens/Login.svelte';
  import NotFound from './screens/NotFound.svelte';
  import Visitor from './screens/Visitor.svelte';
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
  const owner = new OwnerFlow(api);
  const sender = new SenderSession(browserSenderEnv(api));
  // A receive link is read once at startup (the Router already stripped its #key). The session keeps the key in
  // memory only until the slot is claimed, then zero-fills it. Nothing touches the network before Receive (Q59).
  const first = router?.current;
  const receiver = first?.name === 'receive' ? new ReceiverSession(browserReceiverEnv(api, first)) : null;
  const receiverLabel = deviceLabel(navigator.userAgent);
  // Only owner pages ask the server who this is; a receiver link touches no network before Receive (screens.md 3).
  if (router && ['home', 'login', 'invites'].includes(router.current.name)) void owner.check();
  onDestroy(() => {
    owner.destroy();
  });

  // Q57: a stray file drop on a screen without a DropZone must not make the browser open the file.
  function guardFiles(e: DragEvent) {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  }

  const nav = (path: string) => {
    router?.navigate(path);
  };
  // A signed-in owner has no business on /login. Replace, not push: Back must not land on /login again (Q60).
  $effect(() => {
    if (route.name === 'login' && owner.session === 'owner') router?.replace('/');
  });
  const checking = $derived(owner.session === 'checking' && !owner.fatal);

  // The owner's home is the sender journey, with its own BeamLine and banner (SendFrame).
  const sending = $derived(!gallery && route.name === 'home' && owner.session === 'owner' && !owner.fatal);
  // Session expired mid-send: keep the files, sign in again, land back on the review.
  async function signInAgain() {
    sender.again();
    await owner.check();
    nav('/login');
  }
</script>

<svelte:window ondragover={guardFiles} ondrop={guardFiles} />

{#if gallery}
  {#await gallery then m}
    <m.default />
  {/await}
{:else if receiver && route.name === 'receive'}
  <ReceiveFrame session={receiver} label={receiverLabel} />
{:else if sending}
  <SendFrame
    session={sender}
    onsignout={() => {
      sender.dispatch({ type: 'cancel' }); // never leave a transfer running behind a signed-out page
      sender.startOver();
      void owner.signOut().then(() => {
        nav('/');
      });
    }}
    onsignin={() => void signInAgain()}
  />
{:else}
  <Shell
    owner={owner.session === 'owner'}
    onsignout={() =>
      void owner.signOut().then(() => {
        nav('/');
      })}
  >
    {#if owner.fatal}
      {#key owner.fatal}
        <Failed
          code={owner.fatal}
          onretry={() => {
            owner.fatal = undefined;
            void owner.check();
          }}
        />
      {/key}
    {:else if checking && (route.name === 'home' || route.name === 'login')}
      <!-- session check in flight: nothing to show yet -->
    {:else if route.name === 'home'}
      <Visitor onnavigate={nav} />
    {:else if route.name === 'login'}
      <Login
        {owner}
        onsignedin={() => {
          // the /login effect redirects once the session is 'owner'
        }}
      />
    {:else}
      <!-- guest and invites (M2) arrive with their tasks -->
      <NotFound />
    {/if}
  </Shell>
{/if}
