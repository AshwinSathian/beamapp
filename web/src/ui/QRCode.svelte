<script lang="ts">
  import { qrPath } from './qrPath';

  // The link is encoded locally: `uqr` is imported lazily and nothing leaves the page. Error correction M and a
  // 4 module quiet zone (already inside `size`) come from components.md. Until the import resolves a same-size
  // placeholder shows, without the image role.
  interface Props {
    value: string;
    label: string;
  }
  let { value, label }: Props = $props();

  let qr = $state<{ d: string; n: number }>();
  $effect(() => {
    const v = value;
    let live = true;
    void import('uqr')
      .then(({ encode }) => {
        if (!live) return;
        const r = encode(v, { ecc: 'M', border: 4 });
        qr = { d: qrPath(r.data), n: r.size };
      })
      // A failed import leaves the tile empty; the link text under it still works.
      .catch(() => undefined);
    return () => (live = false);
  });
</script>

<div class="qr" role={qr ? 'img' : undefined} aria-label={qr ? label : undefined}>
  <svg viewBox="0 0 {qr?.n ?? 1} {qr?.n ?? 1}" shape-rendering="crispEdges" aria-hidden="true">
    {#if qr}<path fill="currentColor" d={qr.d} />{/if}
  </svg>
</div>

<style>
  /* The tile, not the svg, carries the size: a percentage width on a replaced element inside a shrink-to-fit
     box would fall back to the 300px default (proto.css has the same rule on the svg). */
  .qr {
    box-sizing: border-box;
    justify-self: start;
    width: min(calc(208px + 2 * var(--b-space-4)), 100%);
    padding: var(--b-space-4);
    border-radius: var(--b-radius-inner);
    background: var(--b-text); /* light tile: scanners need dark modules on light */
    color: var(--b-bg);
    line-height: 0;
  }
  svg {
    width: 100%;
    height: auto;
    aspect-ratio: 1;
  }
  @media (min-width: 960px) {
    .qr {
      width: min(calc(232px + 2 * var(--b-space-4)), 100%);
    }
  }
</style>
