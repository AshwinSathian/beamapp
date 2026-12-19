<script lang="ts">
  import Screen from '../../Screen.svelte';
  import StageHeader from '../../StageHeader.svelte';

  // The receiver declined, or cancelled before anything was saved: recv.declined.* / recv.cancelled.*
  // (screens.md 1, notice layout).
  let { cancelled = false }: { cancelled?: boolean } = $props();
</script>

{#snippet stage()}
  <div class="head" data-reveal style:--i={0}>
    <StageHeader
      title={cancelled ? 'You cancelled' : 'You declined'}
      lead="Nothing was saved. Changed your mind? Ask the sender for a new link."
    />
  </div>
{/snippet}

<Screen {stage} />

<style>
  .head {
    display: grid;
    gap: var(--b-space-5);
  }
</style>
