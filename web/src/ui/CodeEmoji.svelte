<script lang="ts">
  // The five-symbol code. Emoji are drawn differently on every platform, so the spoken names are what two people
  // compare aloud. They sit on one line under the tiles, in order, and wrap only between names: a name broken
  // mid-word in a 64px column is hard to read out (audit U1, components.md CodeEmoji). The tiles are decoration
  // (aria-hidden); the list of names is the accessible text.
  interface Props {
    symbols: string[];
    names: string[];
    size?: 'md' | 'sm';
  }
  let { symbols, names, size = 'md' }: Props = $props();
</script>

<div class="sas" class:sm={size === 'sm'} translate="no">
  <div class="tiles" aria-hidden="true">
    {#each symbols as s, i (i)}
      <span class="glyph">{s}</span>
    {/each}
  </div>
  <ol class="names" role="list">
    {#each symbols as _, i (i)}
      <!-- The dot ends a name, so a wrapped line never starts with one. -->
      <li>
        {names[i]?.toLowerCase()}{#if i < symbols.length - 1}<span class="sep" aria-hidden="true">·</span
          >{/if}
      </li>
    {/each}
  </ol>
</div>

<style>
  .sas {
    display: grid;
    gap: var(--b-space-2);
    justify-items: start;
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 64px));
    gap: var(--b-space-2);
  }
  .sm .tiles {
    grid-template-columns: repeat(5, minmax(0, 52px));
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
  .names {
    display: flex;
    flex-wrap: wrap;
    list-style: none;
    margin: 0;
    padding: 0;
    font-size: var(--b-fs-meta);
    line-height: var(--b-lh-tight);
    color: var(--b-text-2);
  }
  .names li {
    white-space: nowrap;
  }
  .sep {
    padding-inline: var(--b-space-1);
  }
</style>
