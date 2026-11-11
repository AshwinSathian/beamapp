<script lang="ts">
  import { onMount } from 'svelte';

  // `compact` (additive, Q54) renders .t-title: while a transfer runs the live percent is the statement.
  interface Props {
    title: string;
    lead?: string | undefined;
    focusOnMount?: boolean;
    compact?: boolean;
  }
  let { title, lead, focusOnMount = true, compact = false }: Props = $props();
  const leadId = $props.id();
  let heading: HTMLHeadingElement;

  // frontend.md 5: the new stage heading takes focus (no ring), and its lead is read with it.
  onMount(() => {
    if (focusOnMount) heading.focus({ preventScroll: true });
  });
</script>

<h1
  bind:this={heading}
  class={compact ? 't-title' : 't-stage'}
  tabindex="-1"
  aria-describedby={lead ? leadId : undefined}
>
  {title}
</h1>
{#if lead}<p id={leadId} class="t-lead">{lead}</p>{/if}

<style>
  h1:focus {
    outline: none;
  }
</style>
