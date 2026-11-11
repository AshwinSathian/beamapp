<script lang="ts">
  import { onMount } from 'svelte';

  // `compact` (additive, Q54) renders .t-title: while a transfer runs the live percent is the statement.
  interface Props {
    title: string;
    lead?: string | undefined;
    focusOnMount?: boolean;
    compact?: boolean;
    /** Untrusted device label; replaces `{device}` in title and lead, isolated for bidi and kept out of translation. */
    device?: string;
  }
  let { title, lead, focusOnMount = true, compact = false, device = '' }: Props = $props();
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
  {@render fill(title)}
</h1>
{#if lead}<p id={leadId} class="t-lead">{@render fill(lead)}</p>{/if}

{#snippet fill(text: string)}{#each text.split('{device}') as part, i (i)}{#if i > 0}<bdi translate="no"
        >{device}</bdi
      >{/if}{part}{/each}{/snippet}

<style>
  h1:focus {
    outline: none;
  }
</style>
