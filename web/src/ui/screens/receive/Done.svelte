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
  import { errorCopy } from '../../errors';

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
  // OPFS staging (sinks.md 1b): the file waits in this tab until the Save file click.
  const staged = $derived(dest === 'opfs-file' ? session.staged : null);
  const folderSave = $derived(dest === 'fsa-file' || dest === 'fsa-dir');
  const zip = $derived(dest === 'sw-zip');
  const rows = $derived(receiverRows(session.entries, s));
  const total = $derived(s.manifest?.fileCount ?? 0);
  const failed = $derived(s.failedFiles.length);
  // A cancel after some files finished (fsa-dir) lands here too: only the finished ones count as arrived.
  const cancelled = $derived(s.phase === 'cancelled');
  // Sets, not per-file scans: 100k files would make these quadratic (audit N7).
  const failedSet = $derived(new Set(s.failedFiles.map((f) => f.fileIdx)));
  const doneSet = $derived(new Set(s.doneFiles));
  const ok = $derived(cancelled ? s.doneFiles.filter((i) => !failedSet.has(i)).length : total - failed);
  const okBytes = $derived(
    session.entries
      .filter((e) => e.kind === 'file' && !failedSet.has(e.i) && (!cancelled || doneSet.has(e.i)))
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

  // The staged file could not be read back for saving: never show a download that is not happening.
  const lost = $derived(dest === 'opfs-file' && session.stagedLost);
  const lostCopy = $derived(errorCopy('write_failed', 'r'));

  const lead = $derived.by(() => {
    if (lost) return undefined; // the write_failed body names a folder; a body for this case needs an owner key
    if (partial) return partial;
    if (staged) return 'The file arrived intact and is waiting in this tab. Save it to keep it.'; // recv.staged.lead
    if (folderSave) {
      return one
        ? `1 file, ${formatSize(okBytes)}, is in the folder you chose. Every byte matched what was sent.`
        : `${count}, ${formatSize(okBytes)}, are in the folder you chose. Every byte matched what was sent.`;
    }
    if (zip) {
      return one
        ? `The file arrived intact. ${browser} is saving it as one zip: check its downloads list to see it finish.`
        : `All ${formatCount(ok)} files arrived intact. ${browser} is saving them as one zip: check its downloads list to see it finish.`;
    }
    return one
      ? `The file arrived intact. ${browser} is saving it: check its downloads list to see it finish.`
      : `All ${formatCount(ok)} files arrived intact. ${browser} is saving them: check its downloads list to see them finish.`;
  });
  const title = $derived(
    lost ? lostCopy.title : staged ? 'Ready to save' : folderSave ? 'Saved' : 'Handed to your browser',
  ); // recv.staged.title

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
    ...(where && !lost ? [{ icon: 'download' as const, title: 'Where to look', body: where }] : []),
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

{#if session.closed || session.discarded}
  <!-- recv-closed: the tab would not close itself; nothing else will happen here. -->
  {#snippet closedStage()}
    <div class="head" data-reveal style:--i={0}>
      <StageHeader
        title="You can close this tab"
        lead={failed > 0 || cancelled || session.discarded || session.stagedLost
          ? undefined
          : 'Everything arrived. Nothing else will happen here.'}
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
      <!-- remount when the file is lost so focus moves to the new title and it is announced -->
      {#key lost}<StageHeader {title} {lead} />{/key}
      {#if folderSave && checked}<p>
          <Badge tone="positive" icon="check" text="Checked after saving" />
        </p>{/if}
    </div>
    <div class="actions" data-reveal style:--i={1}>
      {#if staged}
        <Button
          variant="primary"
          icon="download"
          busy={staged.file === null}
          onclick={() => {
            session.saveStaged();
          }}>Save file</Button
        >
      {/if}
      <!-- Close before a first save would walk away from the only copy: offer it once a save was clicked. -->
      {#if !staged || staged.saves > 0}
        <Button
          variant="secondary"
          onclick={() => {
            session.close();
          }}>Close</Button
        >
      {/if}
      {#if staged}
        <Button
          variant="ghost"
          onclick={() => {
            void session.discardStaged();
          }}>Discard</Button
        >
      {/if}
    </div>
    {#if staged}
      <p class="warn" data-reveal style:--i={2}>Keep this tab open until the download finishes.</p>
    {/if}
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
  .warn {
    margin: 0;
    font-size: var(--b-fs-meta);
    color: var(--b-text-2);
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
