<script lang="ts">
  // UI-MISC gallery (/?gallery&misc): ErrorPanel, Notice, TextMessage, TextComposer, Segmented, LoginForm.
  // A separate view so earlier baselines stay as they were. All text here is made up.
  import ErrorPanel from '../ErrorPanel.svelte';
  import Notice from '../Notice.svelte';
  import TextMessage from '../TextMessage.svelte';
  import TextComposer from '../TextComposer.svelte';
  import Segmented from '../Segmented.svelte';
  import LoginForm from '../LoginForm.svelte';
  import Toast from '../Toast.svelte';
  import Button from '../Button.svelte';
  import { errorCopy } from '../errors';
  import { utf8Bytes } from '../textSize';
  import { P } from '../../engine/params';

  const connect = errorCopy('connect_failed', 's');
  const disk = errorCopy('disk_full', 'r', { n: 1, size: '720 MB' });
  const note =
    'Wi-Fi: Casa Alfama\nPassword: verde-sardinha-42\n\nhttps://example.com/not-a-link <b>not bold</b>';
  let composed = $state(
    'Wi-Fi: Casa Alfama\nPassword: verde-sardinha-42\n\nDoor code is 1708, buzzer on the left.',
  );
  let tooLong = $state('x'.repeat(P.transfer.textMaxBytes + 1));
  let seg = $state('files');
  let toast = $state('');
  let submitted = $state('Nothing submitted');
  let loginError = $state<'login_failed' | 'rate_limited' | undefined>('login_failed');
  let busy = $state(false);
  let ready = $derived(utf8Bytes(tooLong) <= P.transfer.textMaxBytes);
</script>

<div class="gallery">
  <h1 class="t-title">Gallery: misc</h1>

  <section id="g-error" aria-labelledby="g-error-h">
    <h2 id="g-error-h" class="t-label">ErrorPanel</h2>
    {#if connect.detail}<ErrorPanel heading={connect.detail.heading} body={connect.detail.body} />{/if}
    {#if disk.detail}<ErrorPanel heading={disk.detail.heading} body={disk.detail.body} />{/if}
  </section>

  <section id="g-notice" aria-labelledby="g-notice-h">
    <h2 id="g-notice-h" class="t-label">Notice layout</h2>
    <div class="frame">
      <Notice
        title="Open this link in your browser"
        lead="The browser inside this app can’t save files. Open the link in Safari or Chrome and it will work."
        meta="In Instagram, tap the three dots at the top right, then Open in browser."
      >
        {#snippet actions()}
          <Button variant="primary" icon="copy">Copy link</Button>
          <Button variant="secondary">Open in Chrome</Button>
        {/snippet}
      </Notice>
    </div>
  </section>

  <section id="g-text" aria-labelledby="g-text-h">
    <h2 id="g-text-h" class="t-label">TextMessage</h2>
    <TextMessage
      body={note}
      label="A note for you"
      buttonLabel="Copy text"
      copiedText="Text copied"
      fallbackText="Press Ctrl+C or ⌘C to copy"
      bind:message={toast}
    />
    <Toast bind:text={toast} icon="check" />
  </section>

  <section id="g-composer" aria-labelledby="g-composer-h">
    <h2 id="g-composer-h" class="t-label">TextComposer</h2>
    <TextComposer bind:value={composed} maxBytes={P.transfer.textMaxBytes} />
    <TextComposer bind:value={tooLong} maxBytes={P.transfer.textMaxBytes} />
    <p class="t-meta" data-testid="composer-ready">{ready ? 'Ready' : 'Over the limit'}</p>
  </section>

  <section id="g-seg" aria-labelledby="g-seg-h">
    <h2 id="g-seg-h" class="t-label">Segmented control</h2>
    <Segmented
      label="What to send"
      options={[
        { value: 'files', label: 'Files' },
        { value: 'text', label: 'Text' },
      ]}
      bind:value={seg}
    />
    <p class="t-meta" data-testid="seg-value">{seg}</p>
  </section>

  <section id="g-login" aria-labelledby="g-login-h">
    <h2 id="g-login-h" class="t-label">LoginForm</h2>
    <LoginForm
      error={loginError}
      {busy}
      onsubmit={(p: string) => {
        submitted = `Submitted ${p.length} characters`;
        loginError = undefined;
      }}
    />
    <p class="t-meta" data-testid="login-result">{submitted}</p>
    <div class="actions">
      <Button onclick={() => (loginError = 'rate_limited')}>Show rate limit</Button>
      <Button onclick={() => (busy = !busy)}>Toggle busy</Button>
    </div>
  </section>
</div>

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
  .frame {
    border-radius: var(--b-radius);
    background: var(--b-surface-1);
  }
</style>
