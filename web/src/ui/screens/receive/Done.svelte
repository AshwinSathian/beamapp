<script lang="ts">
  import Badge from '../../Badge.svelte';
  import Button from '../../Button.svelte';
  import Facts from '../../Facts.svelte';
  import FileList from '../../FileList.svelte';
  import Screen from '../../Screen.svelte';
  import StageHeader from '../../StageHeader.svelte';
  import TextMessage from '../../TextMessage.svelte';
  import { formatCount, formatSize } from '../../format';
  import type { ReceiverSession } from '../../../flows/receiver.session.svelte';
  import { receiverRows } from '../../../flows/receiverRows';

  // recv-done-folder, recv-done-download, recv-text and recv-closed (screens.md 3). A download is only ever
  // "handed to your browser": the page cannot see it finish. "Checked after saving" and "Verified" appear only
  // when the read-back matched (sinks.md 6); the lead's "Every byte matched what was sent" is the transfer check.
  interface Props {
    session: ReceiverSession;
    /** "{Browser}" of this device, for the downloads copy. */
    browser: string;
    ios: boolean;
  }
  let { session, browser, ios }: Props = $props();
  const s = $derived(session.state);
  const dest = $derived(session.destination?.kind);
  const folderSave = $derived(dest === 'fsa-file' || dest === 'fsa-dir');
  const zip = $derived(dest === 'sw-zip');
  const rows = $derived(receiverRows(session.entries, s));
  const total = $derived(s.manifest?.fileCount ?? 0);
  const failed = $derived(s.failedFiles.length);
  // A cancel after some files finished (fsa-dir) lands here too: only the finished ones count as arrived.
  const cancelled = $derived(s.phase === 'cancelled');
  const ok = $derived(
    cancelled
      ? s.doneFiles.filter((i) => !s.failedFiles.some((f) => f.fileIdx === i)).length
      : total - failed,
  );
  const okBytes = $derived(
    session.entries
      .filter(
        (e) =>
          e.kind === 'file' &&
          !s.failedFiles.some((f) => f.fileIdx === e.i) &&
          (!cancelled || s.doneFiles.includes(e.i)),
      )
      .reduce((n, e) => n + e.size, 0),
  );
  const one = $derived(ok === 1);
  const count = $derived(`${formatCount(ok)} files`);
  // Read-back passed for every file that arrived: show the badge. A single mismatch shows on its row instead.
  const checked = $derived(
    s.verify && ok > 0 && Object.keys(s.verified).length === ok && Object.values(s.verified).every(Boolean),
  );
  const partial = $derived(
    failed > 0 || cancelled
      ? `${formatCount(ok)} of ${formatCount(total)} files arrived. The list shows why the others didn’t.`
      : '',
  );

  const lead = $derived.by(() => {
    if (partial) return partial;
    if (folderSave) {
      return one
        ? `1 file, ${formatSize(okBytes)}, is in the folder you chose. Every byte matched what was sent.`
        : `${count}, ${formatSize(okBytes)}, are in the folder you chose. Every byte matched what was sent.`;
    }
    if (zip) {
      return one
        ? `The file arrived intact. ${browser} is saving it as one zip, so check its downloads list to see it finish.`
        : `All ${formatCount(ok)} files arrived intact. ${browser} is saving them as one zip, so check its downloads list to see it finish.`;
    }
    return one
      ? `The file arrived intact. ${browser} is saving it, so check its downloads list to see it finish.`
      : `All ${formatCount(ok)} files arrived intact. ${browser} is saving them, so check its downloads list to see them finish.`;
  });
  const title = $derived(folderSave ? 'Saved' : 'Handed to your browser');

  // Where to look, per browser (recv.done.where.*); no key exists for other browsers, so none is shown.
  const where = $derived(
    ios && browser === 'Safari'
      ? 'Tap the arrow in Safari’s address bar, or open the Files app and go to Downloads.'
      : browser === 'Chrome'
        ? 'Open Chrome’s menu and choose Downloads.'
        : browser === 'Firefox'
          ? 'Click the arrow in Firefox’s toolbar.'
          : null,
  );
  const facts = $derived([
    ...(where ? [{ icon: 'download' as const, title: 'Where to look', body: where }] : []),
    ...(zip
      ? [
          {
            icon: 'folder' as const,
            title: 'Opening the zip',
            body: 'Open it and it unpacks into a folder next to it.',
          },
        ]
      : []),
  ]);
  const folder = $derived(session.destination?.folder);
</script>

{#if session.closed}
  <!-- recv-closed: the tab would not close itself; nothing else will happen here. -->
  {#snippet closedStage()}
    <div class="head" data-reveal style:--i={0}>
      <StageHeader
        title="You can close this tab"
        lead={failed > 0 || cancelled
          ? undefined
          : 'Everything arrived. Nothing else will happen on this page.'}
      />
    </div>
  {/snippet}
  <Screen stage={closedStage} />
{:else if s.text !== null}
  {#snippet noteStage()}
    <div class="head" data-reveal style:--i={0}>
      <StageHeader
        title="A note for you"
        lead="It’s only on this screen. Copy it before you close the page."
      />
    </div>
  {/snippet}
  {#snippet noteObject()}
    <div class="panel">
      <TextMessage
        body={s.text ?? ''}
        label="A note for you"
        buttonLabel="Copy text"
        copiedText="Text copied"
        fallbackText="Press Ctrl+C or ⌘C to copy"
        bind:message={session.toast}
      />
    </div>
  {/snippet}
  <Screen stage={noteStage} object={noteObject} />
{:else}
  {#snippet stage()}
    <div class="head" data-reveal style:--i={0}>
      <StageHeader {title} {lead} />
      {#if folderSave && checked}<p>
          <Badge tone="positive" icon="check" text="Checked after saving" />
        </p>{/if}
    </div>
    <div class="actions" data-reveal style:--i={1}>
      <Button
        variant="secondary"
        onclick={() => {
          session.close();
        }}>Close</Button
      >
    </div>
  {/snippet}
  {#snippet object()}
    {#if folderSave}
      <FileList title={folder ? 'Saved to ' : 'Saved'} name={folder ?? ''} {rows} />
    {:else}
      {#if failed > 0}<FileList title="Files" meta={formatSize(okBytes)} metaIsSize {rows} />{/if}
      {#if facts.length > 0}<Facts panel items={facts} />{/if}
    {/if}
  {/snippet}
  <Screen {stage} object={folderSave || failed > 0 || facts.length > 0 ? object : undefined} />
{/if}

<style>
  .head {
    display: grid;
    gap: var(--b-space-5);
  }
  .head p {
    margin: 0;
  }
  .panel {
    padding: var(--b-space-6);
    border-radius: var(--b-radius);
    background: var(--b-surface-1);
  }
  @media (min-width: 960px) {
    .panel {
      padding: var(--b-space-8);
    }
  }
</style>
