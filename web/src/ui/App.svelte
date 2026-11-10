<script lang="ts">
  // Shell placeholder; screens arrive in SCR-OWNER. Test builds (VITE_BEAM_TEST=1) mount the component gallery
  // at /?gallery (docs/testing.md 3). Production builds drop the branch and the chunk.
  const gallery =
    import.meta.env.VITE_BEAM_TEST === '1' && new URLSearchParams(location.search).has('gallery')
      ? import('./gallery/Gallery.svelte')
      : null;
</script>

{#if gallery}
  {#await gallery then m}
    <m.default />
  {/await}
{:else}
  <main class="shell">
    <h1>BeamApp</h1>
  </main>
{/if}
