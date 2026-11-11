<script lang="ts">
  import type { Snippet } from 'svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';

  // Skip link, header, BeamLine, Banner, <main id="main">. M1 owner header: Sign out only (Invites from M2).
  // Visitors and receivers get the wordmark only (components.md Shell). Copy: copy.md 3 (shell.*, app.name).
  interface Props {
    owner?: boolean;
    onsignout?: () => void;
    beamline?: Snippet | undefined;
    banner?: Snippet | undefined;
    children: Snippet;
  }
  // Literals below are copy.md keys shell.skip, app.name, shell.signOut until copy.ts exists.
  let { owner = false, onsignout, beamline, banner, children }: Props = $props();
</script>

<div class="shell">
  <a class="skip-link" href="#main">Skip to content</a>
  <header class="header">
    <a class="wordmark" href="/"
      ><span class="mark"><Icon name="mark" /></span><span translate="no">BeamApp</span></a
    >
    {#if owner}
      <div class="header__actions">
        <Button variant="ghost" size="sm" onclick={() => onsignout?.()}>Sign out</Button>
      </div>
    {/if}
  </header>
  {@render beamline?.()}
  {@render banner?.()}
  <main id="main" tabindex="-1">{@render children()}</main>
</div>

<style>
  .shell {
    min-height: 100svh;
    display: flex;
    flex-direction: column;
  }
  .shell > main {
    flex: 1;
  }
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--b-space-4);
    padding: var(--b-space-5) var(--b-margin) 0;
    max-width: calc(var(--b-content-max) + 2 * var(--b-margin));
    width: 100%;
    margin-inline: auto;
  }
  .wordmark {
    display: inline-flex;
    align-items: center;
    gap: var(--b-space-2);
    color: var(--b-text);
    text-decoration: none;
    font-family: var(--b-font-display);
    font-weight: var(--b-weight-display);
    font-size: var(--b-fs-wordmark);
    letter-spacing: var(--b-track-stage);
    min-height: var(--b-touch);
  }
  .mark {
    display: inline-flex;
    color: var(--b-beam);
  }
  .mark :global(svg) {
    width: calc(var(--b-icon) * 1.5);
    height: calc(var(--b-icon) * 0.75);
  }
  .header__actions {
    display: flex;
    gap: var(--b-space-2);
  }
</style>
