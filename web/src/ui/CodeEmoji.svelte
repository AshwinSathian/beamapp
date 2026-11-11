<script lang="ts">
  // The five-symbol code. Emoji are drawn differently on every platform, so the spoken name sits under each
  // glyph: the visible names are the accessible text (components.md), the glyphs are aria-hidden.
  interface Props {
    symbols: string[];
    names: string[];
    size?: 'md' | 'sm';
  }
  let { symbols, names, size = 'md' }: Props = $props();
</script>

<ul class="sas" class:sm={size === 'sm'} role="list" translate="no">
  {#each symbols as s, i (i)}
    <li>
      <span class="glyph" aria-hidden="true">{s}</span><span class="name">{names[i]?.toLowerCase()}</span>
    </li>
  {/each}
</ul>

<style>
  .sas {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 64px));
    gap: var(--b-space-2);
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .sm {
    grid-template-columns: repeat(5, minmax(0, 52px));
  }
  li {
    display: grid;
    gap: var(--b-space-1);
    justify-items: center;
    align-content: start;
    min-width: 0;
  }
  .glyph {
    display: grid;
    place-items: center;
    width: 100%;
    aspect-ratio: 1;
    border-radius: var(--b-radius-inner);
    background: var(--b-surface-2);
    font-size: var(--b-fs-emoji);
    line-height: 1;
  }
  .sm .glyph {
    font-size: var(--b-fs-emoji-sm);
  }
  .name {
    font-size: var(--b-fs-meta);
    line-height: var(--b-lh-tight);
    color: var(--b-text-2);
    text-align: center;
    overflow-wrap: anywhere;
  }
</style>
