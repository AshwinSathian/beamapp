<script lang="ts">
  import type { Snippet } from 'svelte';
  import StageHeader from './StageHeader.svelte';

  // Notice layout (components.md): one column, stage only. Errors without a Detail, login, visitor, not found.
  // Screens key it on the flow state so the heading takes focus on mount (Q54). `actions` is the .actions row,
  // `meta` a small line under it, `children` anything between lead and actions (a form, a link).
  interface Props {
    title: string;
    lead?: string | undefined;
    meta?: string | undefined;
    actions?: Snippet;
    children?: Snippet;
    /** Owner screens (screens.md: stage centred in the height left under the header from 960px). Additive. */
    center?: boolean;
  }
  let { title, lead, meta, actions, children, center = false }: Props = $props();
</script>

<div class="notice" class:center>
  <section class="stage">
    <div class="head" data-reveal style:--i={0}><StageHeader {title} {lead} /></div>
    {#if children}<div data-reveal style:--i={1}>{@render children()}</div>{/if}
    {#if actions}<div class="actions" data-reveal style:--i={2}>{@render actions()}</div>{/if}
    {#if meta}<p class="t-meta" data-reveal style:--i={3}>{meta}</p>{/if}
  </section>
</div>

<style>
  .notice {
    width: 100%;
    max-width: calc(var(--b-content-max) + 2 * var(--b-margin));
    margin-inline: auto;
    padding: var(--b-space-6) var(--b-margin) var(--b-space-16);
  }
  @media (min-width: 960px) {
    .notice {
      padding-top: var(--b-space-10);
    }
  }
  @media (min-width: 960px) {
    :global(main:has(> .notice.center)) {
      display: flex;
      flex-direction: column;
    }
    .center {
      flex: 1;
      display: grid;
      align-content: center;
      padding-top: 0;
      padding-bottom: var(--b-space-20);
    }
  }
  .stage {
    display: grid;
    gap: var(--b-space-5);
    align-content: start;
  }
  .head {
    display: grid;
    gap: var(--b-space-5);
  }
</style>
