<script lang="ts">
  interface Props {
    path: 'direct' | 'relayed';
  }
  let { path }: Props = $props();
</script>

<!-- The word is the explanation; the dot is decoration (hollow = relayed, so colour is never the only cue). -->
<span class="pathtag" class:relayed={path === 'relayed'}>{path === 'direct' ? 'Direct' : 'Relayed'}</span>

<style>
  .pathtag {
    margin-inline-start: auto;
    display: inline-flex;
    align-items: center;
    gap: var(--b-space-2);
    font-size: var(--b-fs-meta);
    color: var(--b-text-2);
  }
  .pathtag::before {
    content: '';
    width: var(--b-dot);
    height: var(--b-dot);
    border-radius: 50%;
    background: var(--b-beam);
  }
  .relayed::before {
    background: transparent;
    box-shadow: inset 0 0 0 1.5px var(--b-text-2);
  }
</style>
