<script lang="ts">
  import Button from '../../Button.svelte';
  import ErrorPanel from '../../ErrorPanel.svelte';
  import FileList from '../../FileList.svelte';
  import Screen from '../../Screen.svelte';
  import StageHeader from '../../StageHeader.svelte';
  import { errorCopy } from '../../errors';
  import { formatSize } from '../../format';
  import { canVerify } from '../../../flows/receiver';
  import type { ReceiverSession } from '../../../flows/receiver.session.svelte';
  import { receiverRows } from '../../../flows/receiverRows';
  import { blobCap } from '../../../sinks/select';
  import { needsZip64Warning } from '../../../sinks/zip';
  import { reviewTitle } from './view';

  // recv-review (reviewing, choosingDestination; screens.md 3). The Save buttons call session.save() straight from
  // their click handler: the picker opens inside the user gesture (sinks.md 2), nothing awaits first.
  interface Props {
    session: ReceiverSession;
    ios: boolean;
  }
  let { session, ios }: Props = $props();
  const s = $derived(session.state);
  const m = $derived(s.manifest);
  const kind = $derived(m?.sink.kind);
  const choosing = $derived(s.phase === 'choosingDestination');
  const rows = $derived(receiverRows(session.entries, s));
  const total = $derived(formatSize(m?.totalBytes ?? 0));
  const n = $derived(m?.fileCount ?? 0);
  const plural = new Intl.PluralRules('en');
  const fsa = $derived(kind === 'fsa-file' || kind === 'fsa-dir');
  // Verify after saving: read-back is possible only where the page can re-read the file, and only while one `done`
  // frame can carry a digest per file (Q30): above that the option is hidden, never degraded.
  const offerVerify = $derived(fsa && canVerify(m) && session.verifyAvailable);
  let verify = $state(false);

  const lead = $derived.by(() => {
    switch (kind) {
      case 'fsa-file':
        return 'Choose a folder and they’ll be saved there as they arrive.'; // recv.review.leadFolder minus its folder sentence
      case 'fsa-dir':
        return 'Choose a folder and they’ll be saved there as they arrive. Folders keep their structure.';
      case 'sw-zip':
        return 'They’ll download as one zip through your browser.';
      case 'opfs-file':
        return 'It’s kept in this tab as it arrives. Save it when it’s all here.'; // recv.review.leadStaged (pending patch)
      default:
        return 'They’ll download through your browser as they arrive.';
    }
  });
  const downloadLabel = $derived(
    plural.select(n) === 'one' ? 'Download' : `Download ${n.toLocaleString('en')} files`,
  );
  const zipNote = $derived(
    m && needsZip64Warning(m.totalBytes) && (kind === 'sw-zip' || (kind === 'fsa-dir' && session.canZip)),
  );
  const blockedBody = $derived(errorCopy('folder_blocked', 'r', { folder: 'that folder' }));
</script>

{#snippet stage()}
  <div class="head" data-reveal style:--i={0}>
    <StageHeader title={reviewTitle(n, total)} {lead} />
  </div>
  {#if s.notice === 'folder_blocked'}
    <div role="alert" data-reveal style:--i={1}>
      <ErrorPanel heading={blockedBody.title} body={blockedBody.body} />
    </div>
  {/if}
  {#if offerVerify}
    <label class="verify" data-reveal style:--i={1}>
      <input type="checkbox" bind:checked={verify} />
      <span>Verify after saving</span>
    </label>
  {/if}
  <div class="actions" data-reveal style:--i={2}>
    {#if kind === 'fsa-file'}
      <Button
        variant="primary"
        icon="download"
        busy={choosing}
        onclick={() => {
          session.save(verify);
        }}>Save</Button
      >
    {:else if kind === 'fsa-dir'}
      <Button
        variant="primary"
        icon="folder"
        busy={choosing}
        onclick={() => {
          session.save(verify);
        }}>Save to a folder</Button
      >
      {#if session.canZip}
        <Button
          variant="secondary"
          icon="download"
          disabled={choosing}
          onclick={() => {
            session.save(false, true);
          }}>Download as zip</Button
        >
      {/if}
    {:else if kind === 'opfs-file'}
      <Button
        variant="primary"
        icon="download"
        busy={choosing}
        onclick={() => {
          session.save(false);
        }}>Save</Button
      >
    {:else if kind === 'sw-zip'}
      <Button
        variant="primary"
        icon="download"
        busy={choosing}
        onclick={() => {
          session.save(false);
        }}>Download as zip</Button
      >
    {:else}
      <Button
        variant="primary"
        icon="download"
        busy={choosing}
        onclick={() => {
          session.save(false);
        }}>{downloadLabel}</Button
      >
    {/if}
    <Button
      variant="ghost"
      disabled={choosing}
      onclick={() => {
        session.decline();
      }}>Decline</Button
    >
  </div>
  {#if zipNote}
    <p class="meta" data-reveal style:--i={3}>
      This zip is over 4 GB. If it won’t open, use The Unarchiver (Mac) or 7-Zip (Windows).
    </p>
  {/if}
  {#if kind === 'blob'}
    <p class="meta" data-reveal style:--i={3}>
      This browser can save up to {formatSize(blobCap(ios))}. For more, open the link on a computer.
    </p>
  {/if}
{/snippet}
{#snippet object()}
  <FileList title="Coming to you" meta={total} metaIsSize {rows} />
{/snippet}

<Screen {stage} {object} />

<style>
  .head {
    display: grid;
    gap: var(--b-space-5);
  }
  .meta {
    margin: 0;
    font-size: var(--b-fs-meta);
    color: var(--b-text-3);
  }
  .verify {
    display: inline-flex;
    align-items: center;
    gap: var(--b-space-3);
    min-height: var(--b-control);
    font-size: var(--b-fs-ui);
    color: var(--b-text-2);
    cursor: pointer;
  }
  .verify input {
    inline-size: var(--b-icon-md);
    block-size: var(--b-icon-md);
    accent-color: var(--b-beam);
    cursor: pointer;
  }
  @media (pointer: coarse) {
    .verify {
      min-height: var(--b-touch);
    }
  }
</style>
