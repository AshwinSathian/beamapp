<script lang="ts">
  // Component gallery (test builds only, /?gallery). Each UI task adds its components in every state from
  // docs/design/components.md; web/e2e/visual.spec.ts screenshots it. `?gallery&visitor` shows the visitor header.
  import Shell from '../Shell.svelte';
  import Icon from '../Icon.svelte';
  import Button from '../Button.svelte';
  import IconButton from '../IconButton.svelte';
  import Badge from '../Badge.svelte';
  import Banner from '../Banner.svelte';
  import Toast from '../Toast.svelte';
  import Dialog from '../Dialog.svelte';
  import BeamGallery from './BeamGallery.svelte';
  import FilesGallery from './FilesGallery.svelte';
  import ShareGallery from './ShareGallery.svelte';
  import MiscGallery from './MiscGallery.svelte';
  import ReceiveGallery from './ReceiveGallery.svelte';
  import SendGallery from './SendGallery.svelte';
  import { ICON_NAMES } from '../icons';

  const beam = new URLSearchParams(location.search).has('beam');
  const files = new URLSearchParams(location.search).has('files');
  const share = new URLSearchParams(location.search).has('share');
  const misc = new URLSearchParams(location.search).has('misc');
  const send = new URLSearchParams(location.search).get('send');
  const recv = new URLSearchParams(location.search).get('recv');
  const owner = !new URLSearchParams(location.search).has('visitor');
  const variants = ['primary', 'secondary', 'ghost', 'danger'] as const;
  const sizes = ['sm', 'md', 'default', 'lg'] as const;
  let sheet = $state<'' | 'allow' | 'confirm'>('');
  let toast = $state('');
  let clicks = $state(0);
  let busy = $state(false);
  let signedOut = $state(0);
  const noop = () => {};
</script>

{#if recv}
  <ReceiveGallery />
{:else if send}
  <SendGallery />
{:else}
  <Shell {owner} onsignout={() => signedOut++}>
    {#snippet banner()}
      <Banner icon="screen" text="Keep this screen open until it’s done." always />
    {/snippet}

    {#if beam}
      <BeamGallery />
    {:else if files}
      <FilesGallery />
    {:else if share}
      <ShareGallery />
    {:else if misc}
      <MiscGallery />
    {:else}
      <div class="gallery">
        <h1 class="t-title">Gallery: foundation</h1>
        <p class="t-meta" data-testid="signouts">Sign out clicks: {signedOut}</p>

        <section id="g-icon" aria-labelledby="g-icon-h">
          <h2 id="g-icon-h" class="t-label">Icon</h2>
          <ul role="list" class="grid">
            {#each ICON_NAMES as name (name)}
              <li class="cell"><Icon {name} /><span class="t-meta">{name}</span></li>
            {/each}
          </ul>
          <ul role="list" class="row">
            {#each sizes as s (s)}
              <li class="cell">
                <Icon name="link" size={s} /><span class="t-meta">{s}</span>
              </li>
            {/each}
          </ul>
        </section>

        <section id="g-button" aria-labelledby="g-button-h">
          <h2 id="g-button-h" class="t-label">Button</h2>
          {#each variants as v (v)}
            <div class="actions">
              <Button variant={v} icon="file" onclick={() => clicks++}>{v}</Button>
              <Button variant={v} size="sm">{v} small</Button>
              <Button variant={v} disabled>{v} disabled</Button>
              <Button variant={v} busy>{v} busy…</Button>
            </div>
          {/each}
          <div class="actions">
            <Button variant="primary" href="#g-button">Link as button</Button>
            <Button
              variant="primary"
              {busy}
              onclick={() => {
                busy = true;
                setTimeout(() => (busy = false), 600);
              }}>{busy ? 'Signing in…' : 'Sign in'}</Button
            >
            <Button variant="secondary" icon="plus"
              >A long label that wraps on a narrow phone at 200% zoom</Button
            >
            <Button variant="ghost">Ghost first in the row</Button>
          </div>
          <p class="t-meta" data-testid="clicks">Clicks: {clicks}</p>
        </section>

        <section id="g-iconbutton" aria-labelledby="g-iconbutton-h">
          <h2 id="g-iconbutton-h" class="t-label">IconButton</h2>
          <div class="row">
            <IconButton icon="close" label="Close" onclick={noop} />
            <IconButton icon="copy" label="Copy link" onclick={() => (toast = 'Link copied')} />
            <IconButton icon="share" label="Share" onclick={noop} />
          </div>
        </section>

        <section id="g-badge" aria-labelledby="g-badge-h">
          <h2 id="g-badge-h" class="t-label">Badge</h2>
          <div class="row">
            <Badge tone="positive" icon="check" text="Checked after saving" />
            <Badge tone="positive" icon="check" text="Used" />
            <Badge tone="danger" icon="alert" text="Couldn’t be saved" />
            <Badge tone="positive" text="No icon" />
          </div>
        </section>

        <section id="g-banner" aria-labelledby="g-banner-h">
          <h2 id="g-banner-h" class="t-label">Banner (forced visible; keepOpen is touch-only in the app)</h2>
          <div class="stack">
            <Banner icon="screen" text="Keep this screen open until it’s done." always />
            <Banner icon="alert" text="Connection dropped. Keep both pages open." always />
          </div>
        </section>

        <section id="g-toast" aria-labelledby="g-toast-h">
          <h2 id="g-toast-h" class="t-label">Toast</h2>
          <div class="stack">
            <Toast text="Link copied" icon="check" inline />
            <Toast text="Stopped" inline />
          </div>
          <div class="actions">
            <Button onclick={() => (toast = 'Link copied')}>Show toast</Button>
          </div>
          <Toast bind:text={toast} icon="check" />
        </section>

        <section id="g-dialog" aria-labelledby="g-dialog-h">
          <h2 id="g-dialog-h" class="t-label">Dialog and sheet</h2>
          <div class="actions">
            <Button onclick={() => (sheet = 'allow')}>Open allow-style dialog</Button>
            <Button onclick={() => (sheet = 'confirm')}>Open confirmation</Button>
          </div>
        </section>
      </div>
    {/if}

    <Dialog
      open={sheet === 'allow'}
      title="Someone opened your link"
      describedby="g-allow-body"
      onescape={() => (sheet = '')}
    >
      <p class="t-meta">It says it’s <bdi>Chrome on Android</bdi></p>
      <p id="g-allow-body">If they read out the same five symbols, allow them to receive 3 files.</p>
      {#snippet actions()}
        <Button variant="secondary" onclick={() => (sheet = '')}>Deny</Button>
        <Button variant="primary" onclick={() => (sheet = '')}>Allow</Button>
      {/snippet}
    </Dialog>

    <Dialog open={sheet === 'confirm'} title="Stop sending?" focus="safe" onescape={() => (sheet = '')}>
      <p>What’s already arrived stays on their device.</p>
      {#snippet actions()}
        <Button variant="secondary" onclick={() => (sheet = '')}>Keep sending</Button>
        <Button variant="danger" onclick={() => (sheet = '')}>Stop sending</Button>
      {/snippet}
    </Dialog>
  </Shell>
{/if}

<style>
  .gallery {
    display: grid;
    gap: var(--b-space-10);
    max-width: calc(var(--b-content-max) + 2 * var(--b-margin));
    margin-inline: auto;
    padding: var(--b-space-8) var(--b-margin) var(--b-space-20);
  }
  section {
    display: grid;
    gap: var(--b-space-4);
    align-content: start;
  }
  .grid,
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--b-space-4);
    align-items: center;
  }
  .stack {
    display: grid;
    gap: var(--b-space-3);
    justify-items: start;
  }
  .cell {
    display: inline-flex;
    align-items: center;
    gap: var(--b-space-2);
    color: var(--b-text);
  }
</style>
