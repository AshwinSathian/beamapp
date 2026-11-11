<script lang="ts">
  // UI-SHARE gallery (/?gallery&share): ShareCard, QRCode, CopyField, CodeEmoji and AllowPrompt. A separate
  // view so the earlier baselines stay as they were. The link is made up.
  import ShareCard from '../ShareCard.svelte';
  import CopyField from '../CopyField.svelte';
  import CodeEmoji from '../CodeEmoji.svelte';
  import AllowPrompt from '../AllowPrompt.svelte';
  import Toast from '../Toast.svelte';
  import Button from '../Button.svelte';

  const link = 'https://beam.ashwinsathian.com/r/k3Jw9Qe2Vt7LmP0aXs4rYb#Zx81PqT4mNv0Lw2kHs6dGa';
  const symbols = ['🦊', '🌵', '🚲', '🍋', '🪁'];
  const names = ['fox', 'cactus', 'bicycle', 'lemon', 'kite'];
  let allow = $state<'' | 'files' | 'text'>('');
  let result = $state('No choice yet');
  let toast = $state('');
  const answer = (r: string) => {
    result = r;
    allow = '';
  };
</script>

<div class="gallery">
  <h1 class="t-title">Gallery: share</h1>

  <section id="g-share" aria-labelledby="g-share-h">
    <h2 id="g-share-h" class="t-label">ShareCard and QRCode</h2>
    <ShareCard {link} scan="Or scan this with the other device’s camera." qrLabel="QR code for the link" />
  </section>

  <section id="g-copy" aria-labelledby="g-copy-h">
    <h2 id="g-copy-h" class="t-label">CopyField</h2>
    <CopyField
      value={link}
      label="Invite link"
      buttonLabel="Copy"
      copiedText="Link copied"
      fallbackText="Press Ctrl+C or ⌘C to copy"
      bind:message={toast}
    />
    <Toast bind:text={toast} icon="check" />
  </section>

  <section id="g-code" aria-labelledby="g-code-h">
    <h2 id="g-code-h" class="t-label">CodeEmoji (md, sm)</h2>
    <CodeEmoji {symbols} {names} />
    <CodeEmoji {symbols} {names} size="sm" />
  </section>

  <section id="g-allow" aria-labelledby="g-allow-h">
    <h2 id="g-allow-h" class="t-label">AllowPrompt</h2>
    <div class="actions">
      <Button onclick={() => (allow = 'files')}>Open allow prompt</Button>
      <Button onclick={() => (allow = 'text')}>Open allow prompt (note)</Button>
    </div>
    <p class="t-meta" data-testid="allow-result">{result}</p>
  </section>
</div>

<AllowPrompt
  open={allow !== ''}
  device="Chrome on Android"
  count={allow === 'text' ? 0 : 3}
  {symbols}
  {names}
  onallow={() => {
    answer('Allowed');
  }}
  ondeny={() => {
    answer('Denied');
  }}
/>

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
</style>
