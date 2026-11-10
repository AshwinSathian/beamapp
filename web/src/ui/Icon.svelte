<script lang="ts">
  import { ICONS, type IconName } from './icons';

  interface Props {
    name: IconName;
    size?: 'sm' | 'md' | 'default' | 'lg';
  }
  let { name, size = 'default' }: Props = $props();
  const def = $derived(ICONS[name]);
</script>

<svg
  class="icon icon--{size}"
  viewBox={def.box}
  aria-hidden="true"
  focusable="false"
  fill={def.sw ? 'none' : 'currentColor'}
  stroke={def.sw ? 'currentColor' : 'none'}
  stroke-width={def.sw || undefined}
  stroke-linecap="round"
  stroke-linejoin="round"
>
  {#each def.shapes as s, i (i)}
    {#if s[0] === 'path'}
      <path d={s[1]} />
    {:else if s[0] === 'rect'}
      <rect x={s[1]} y={s[2]} width={s[3]} height={s[4]} rx={s[5]} />
    {:else}
      <circle cx={s[1]} cy={s[2]} r={s[3]} />
    {/if}
  {/each}
</svg>

<style>
  .icon {
    flex: none;
    width: var(--b-icon);
    height: var(--b-icon);
  }
  .icon--sm {
    width: var(--b-icon-sm);
    height: var(--b-icon-sm);
  }
  .icon--md {
    width: var(--b-icon-md);
    height: var(--b-icon-md);
  }
  .icon--lg {
    width: var(--b-icon-lg);
    height: var(--b-icon-lg);
  }
</style>
