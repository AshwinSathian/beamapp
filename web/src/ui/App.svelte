<script lang="ts">
  import { onDestroy } from 'svelte';
  import { Router, type Route } from '../app/router';
  import { OwnerFlow } from '../flows/owner.svelte';
  import { createApi } from '../net/api';
  import Notice from './Notice.svelte';
  import Shell from './Shell.svelte';
  import Failed from './screens/Failed.svelte';
  import Login from './screens/Login.svelte';
  import NotFound from './screens/NotFound.svelte';
  import Visitor from './screens/Visitor.svelte';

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

  const owner = new OwnerFlow(createApi({ fetch: (u, i) => fetch(u, i) }));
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
</script>

<svelte:window ondragover={guardFiles} ondrop={guardFiles} />

{#if gallery}
  {#await gallery then m}
    <m.default />
  {/await}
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
      {#key owner.session}
        {#if owner.session === 'owner'}
          <!-- SCR-SENDER replaces this with the send screens -->
          <Notice
            center
            title="Send files straight to another device"
            lead="Pick what to send and you get a one-time link. Nothing is stored on a server, so keep this page open until it’s done."
          />
        {:else}
          <Visitor onnavigate={nav} />
        {/if}
      {/key}
    {:else if route.name === 'login'}
      <Login
        {owner}
        onsignedin={() => {
          // the /login effect redirects once the session is 'owner'
        }}
      />
    {:else}
      <!-- receive (SCR-RECEIVER), guest and invites (M2) arrive with their tasks -->
      <NotFound />
    {/if}
  </Shell>
{/if}
