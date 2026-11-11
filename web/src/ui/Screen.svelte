<script lang="ts">
  import type { Snippet } from 'svelte';

  // The stage (headline, lead, actions) with its object column (panel, drop zone, error detail), docs/design/screens.md.
  // One column below 960px; from 960px stage and object share one centre line, centred in the height under the
  // BeamLine (proto.css .c-main). Without `object` the stage is alone, in the same position.
  interface Props {
    stage: Snippet;
    object?: Snippet | undefined;
    /** Keep the object mounted (a DropZone listens on the window) but not shown. */
    hideObject?: boolean;
  }
  let { stage, object, hideObject = false }: Props = $props();
</script>

<div class="screen" class:single={!object || hideObject}>
  <section class="stage">{@render stage()}</section>
  {#if object}<div class="object" hidden={hideObject} data-reveal="object" style:--i={2}>
      {@render object()}
    </div>{/if}
</div>

<style>
  .screen {
    width: 100%;
    max-width: calc(var(--b-content-max) + 2 * var(--b-margin));
    margin-inline: auto;
    padding: var(--b-space-6) var(--b-margin) var(--b-space-16);
    display: grid;
    gap: var(--b-space-10);
    align-content: start;
  }
  .screen > * {
    align-self: start;
  }
  .stage {
    display: grid;
    gap: var(--b-space-5);
    align-content: start;
  }
  /* Children of the stage render in the parent's scope: their layout is set here. */
  @media (min-width: 960px) {
    .screen {
      grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
      column-gap: var(--b-space-16);
      padding-top: var(--b-space-10);
      flex: 1;
      align-content: center;
      align-items: center;
      padding-bottom: var(--b-space-20);
    }
    .single {
      grid-template-columns: minmax(0, 1fr);
    }
    .screen > * {
      align-self: center;
    }
    :global(main:has(> .screen)) {
      display: flex;
      flex-direction: column;
    }
  }
</style>
