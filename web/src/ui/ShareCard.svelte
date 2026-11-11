<script lang="ts">
  import QRCode from './QRCode.svelte';

  // Object column of the sharing screen: QR tile, the scan line and the full link as selectable text. The
  // link carries K_link in its fragment: it is rendered, never logged or sent anywhere. Copy and Share
  // buttons belong to the stage actions, not here.
  interface Props {
    link: string;
    scan: string;
    qrLabel: string;
  }
  let { link, scan, qrLabel }: Props = $props();
</script>

<div class="share">
  <QRCode value={link} label={qrLabel} />
  <p class="t-small">{scan}</p>
  <p class="link t-code" translate="no">{link}</p>
</div>

<style>
  .share {
    display: grid;
    gap: var(--b-space-5);
    padding: var(--b-space-6);
    border-radius: var(--b-radius);
    background: var(--b-surface-1);
  }
  @media (min-width: 960px) {
    .share {
      padding: var(--b-space-8);
    }
  }
  .link {
    color: var(--b-text-2);
    font-size: var(--b-fs-small);
    -webkit-user-select: all;
    user-select: all;
  }
</style>
