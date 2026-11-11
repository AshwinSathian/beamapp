<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import { errorCopy } from './errors';

  // Owner passphrase form (components.md LoginForm). The component never talks to the network: `onsubmit` gets the
  // passphrase and the flow or screen posts it. The value is never logged and never held in state: the field is
  // cleared on submit and on unmount. `error` shows the inline line (login_failed, or rate_limited which replaces
  // it); focus returns to the field whenever an error appears. Paste is allowed. Show/hide is a plain toggle button.
  interface Props {
    onsubmit: (passphrase: string) => void;
    busy?: boolean;
    error?: 'login_failed' | 'rate_limited' | undefined;
  }
  let { onsubmit, busy = false, error }: Props = $props();

  const uid = $props.id();
  let input = $state<HTMLInputElement>();
  let shown = $state(false);
  const line = $derived(
    error === 'login_failed' ? errorCopy(error, 's').title : error ? errorCopy(error, 's').body : '',
  );

  $effect(() => {
    if (error) void tick().then(() => input?.focus());
  });
  onDestroy(() => {
    if (input) input.value = '';
  });

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy || !input || !input.value) return;
    const pass = input.value;
    input.value = '';
    onsubmit(pass);
  }
</script>

<form class="panel" onsubmit={submit} novalidate>
  <div class="field">
    <label for="{uid}-p">Passphrase</label>
    <div class="row">
      <input
        id="{uid}-p"
        bind:this={input}
        name="passphrase"
        type={shown ? 'text' : 'password'}
        autocomplete="current-password"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={error ? `${uid}-e` : undefined}
      />
      <Button variant="ghost" size="sm" onclick={() => (shown = !shown)}>{shown ? 'Hide' : 'Show'}</Button>
    </div>
    {#if error}
      <p id="{uid}-e" class="error"><Icon name="alert" size="sm" />{line}</p>
    {/if}
  </div>
  <div class="actions">
    <Button variant="primary" type="submit" {busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
  </div>
</form>

<style>
  .panel {
    display: grid;
    gap: var(--b-space-5);
    align-content: start;
    max-width: 480px;
    padding: var(--b-space-6);
    border-radius: var(--b-radius);
    background: var(--b-surface-1);
  }
  @media (min-width: 960px) {
    .panel {
      padding: var(--b-space-8);
    }
  }
  .field {
    display: grid;
    gap: var(--b-space-2);
  }
  label {
    font-size: var(--b-fs-small);
    font-weight: var(--b-weight-strong);
    color: var(--b-text);
  }
  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: var(--b-space-2);
    align-items: center;
  }
  input {
    width: 100%;
    min-height: var(--b-control);
    padding: 0 var(--b-space-5);
    border: 0;
    border-radius: var(--b-radius-inner);
    background: var(--b-surface-2);
    box-shadow: inset 0 0 0 1.5px var(--b-line-strong);
    color: var(--b-text);
    font-size: var(--b-fs-ui);
    transition: box-shadow var(--b-dur-fast) var(--b-ease-out);
  }
  input:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 2px var(--b-beam);
  }
  input[aria-invalid='true'] {
    box-shadow: inset 0 0 0 2px var(--b-danger);
  }
  .error {
    display: flex;
    gap: var(--b-space-2);
    align-items: center;
    font-size: var(--b-fs-small);
    color: var(--b-danger);
  }
  .panel :global(.actions) {
    margin-top: 0;
  }
</style>
