<script lang="ts">
  import Button from '../../Button.svelte';
  import FileList from '../../FileList.svelte';
  import Screen from '../../Screen.svelte';
  import StageHeader from '../../StageHeader.svelte';
  import { P } from '../../../engine/params';
  import { FAIL_TEXT, UNSENDABLE_TEXT, baseName, senderRows } from '../../../flows/senderRows';
  import type { SenderSession } from '../../../flows/sender.session.svelte';
  import { formatCount, formatSize } from '../../format';

  // send-review (screens.md 2). `busy` = creating the slot (Create link says "Creating…").
  interface Props {
    session: SenderSession;
    busy: boolean;
    onadd: () => void;
  }
  let { session, busy, onadd }: Props = $props();

  const files = $derived(session.fileItems);
  const total = $derived(files.reduce((n, f) => n + f.size, 0));
  const plural = new Intl.PluralRules('en');
  const title = $derived(
    `${plural.select(files.length) === 'one' ? '1 file' : `${formatCount(files.length)} files`}, ${formatSize(total)}`,
  );
  const rows = $derived([
    ...senderRows(files, 'pick', { sentBytes: 0, ackedBytes: 0 }, []),
    // Q57: what the browser would not hand over is shown, never dropped silently
    ...[
      ...session.unreadable.map((p) => [p, FAIL_TEXT.unreadable] as const),
      ...session.unsendable.map((p) => [p, UNSENDABLE_TEXT] as const),
    ].map(([p, reason], i) => ({
      id: files.length + i,
      name: baseName(p),
      size: 0,
      status: 'failed' as const,
      reason,
    })),
  ]);
  const blobCap = $derived(
    total > P.sink.blobMaxBytesIOS
      ? `Phones can receive up to ${formatSize(P.sink.blobMaxBytesIOS)} in Safari. Larger transfers need a desktop browser on the other end.`
      : undefined,
  );
</script>

<Screen>
  {#snippet stage()}
    <div class="head" data-reveal style:--i={0}>
      <StageHeader
        {title}
        lead="Create a link and send it to the other device. It works once, for one device."
      />
      {#if blobCap}<p class="t-meta">{blobCap}</p>{/if}
    </div>
    <div class="actions" data-reveal style:--i={1}>
      <Button
        variant="primary"
        icon="link"
        {busy}
        disabled={files.length === 0 && session.dirCount === 0}
        onclick={() => {
          session.share();
        }}>{busy ? 'Creating…' : 'Create link'}</Button
      >
      <Button variant="secondary" icon="plus" onclick={onadd}>Add more</Button>
      <Button
        variant="ghost"
        onclick={() => {
          session.clear();
        }}>Clear</Button
      >
    </div>
    {#if session.tooMany}
      <p class="t-meta" data-reveal style:--i={2}>
        That’s more than 100,000 items. Send a smaller folder, or zip it first.
      </p>
    {/if}
  {/snippet}
  {#snippet object()}
    <FileList title="Files" meta={formatSize(total)} metaIsSize {rows} />
  {/snippet}
</Screen>

<style>
  .head {
    display: grid;
    gap: var(--b-space-5);
  }
</style>
