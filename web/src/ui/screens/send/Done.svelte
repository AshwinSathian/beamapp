<script lang="ts">
  import Button from '../../Button.svelte';
  import FileList from '../../FileList.svelte';
  import Screen from '../../Screen.svelte';
  import StageHeader from '../../StageHeader.svelte';
  import { formatCount, formatElapsed, formatSize } from '../../format';
  import { senderRows } from '../../../flows/senderRows';
  import type { SenderSession } from '../../../flows/sender.session.svelte';

  // send-done and send-partial (screens.md 2). A text-only send has no file list.
  interface Props {
    session: SenderSession;
  }
  let { session }: Props = $props();
  const s = $derived(session.state);
  const partial = $derived(s.phase === 'partial');
  const files = $derived(session.fileItems);
  const rows = $derived(senderRows(files, s.phase, s.progress, s.failedFiles));
  const total = $derived(files.reduce((n, f) => n + f.size, 0));
  const device = $derived(s.peer?.label ?? '');
  const plural = new Intl.PluralRules('en');
  const failed = $derived(s.failedFiles.length);

  const title = $derived(
    s.text !== null
      ? 'Sent'
      : partial
        ? `${formatCount(files.length - failed)} of ${formatCount(files.length)} files sent`
        : 'Sent',
  );
  const lead = $derived.by(() => {
    if (s.text !== null) return 'Your note reached {device}.';
    if (!partial) {
      const n = plural.select(files.length) === 'one' ? '1 file' : `${formatCount(files.length)} files`;
      return `${n}, ${formatSize(total)}, reached {device} in ${formatElapsed(session.elapsedSeconds)}.`;
    }
    if (failed === 1 && s.failedFiles[0]?.reason === 'changed') {
      return 'One file changed on this device while sending, so it was skipped. Send it again with a new link.';
    }
    return plural.select(failed) === 'one'
      ? '1 file was skipped. The list shows why. Send it again with a new link.'
      : `${formatCount(failed)} files were skipped. The list shows why. Send them again with a new link.`;
  });
</script>

{#snippet stage()}
  <div class="head" data-reveal style:--i={0}>
    <StageHeader {title} {lead} {device} />
    {#if !partial}
      <p class="t-small">That’s the lot. Close this page whenever you like.</p>
    {/if}
  </div>
  <div class="actions" data-reveal style:--i={1}>
    {#if partial}
      <Button
        variant="primary"
        icon="retry"
        onclick={() => {
          session.retryFailed();
        }}>{failed === 1 ? 'Send the skipped file' : 'Send the skipped files'}</Button
      >
      <Button
        variant="ghost"
        onclick={() => {
          session.startOver();
        }}>Done</Button
      >
    {:else}
      <Button
        variant="primary"
        icon="plus"
        onclick={() => {
          session.startOver();
        }}>Send more</Button
      >
    {/if}
  </div>
{/snippet}
{#snippet object()}
  {#if rows.length}
    <FileList
      title="Files"
      meta="{formatCount(rows.filter((r) => r.status === 'done').length)} of {formatCount(rows.length)} done"
      {rows}
    />
  {/if}
{/snippet}

<Screen {stage} object={rows.length > 0 ? object : undefined} />

<style>
  .head {
    display: grid;
    gap: var(--b-space-5);
  }
</style>
