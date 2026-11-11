<script lang="ts">
  import Icon from './Icon.svelte';

  // Object-column detail for errors that have one (components.md ErrorPanel). No role="alert": the focused
  // headline already announces the error and the panel is read in normal order.
  interface Props {
    heading: string;
    body: string;
  }
  let { heading, body }: Props = $props();
</script>

<div class="error">
  <p class="head"><Icon name="alert" /><span>{heading}</span></p>
  <p class="t-body">{body}</p>
</div>

<style>
  .error {
    display: grid;
    gap: var(--b-space-4);
    padding: var(--b-space-6);
    border-radius: var(--b-radius);
    background: var(--b-danger-tint);
  }
  .head {
    display: flex;
    gap: var(--b-space-3);
    align-items: center;
    color: var(--b-danger);
    font-family: var(--b-font-display);
    font-weight: var(--b-weight-display);
    font-size: var(--b-fs-panel);
    letter-spacing: var(--b-track-panel);
    text-wrap: balance;
  }
  .head :global(svg) {
    flex: none;
  }
  .error .t-body {
    color: var(--b-text);
  }
</style>
