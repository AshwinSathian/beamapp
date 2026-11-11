<script lang="ts">
  import Button from '../../Button.svelte';
  import FileList from '../../FileList.svelte';
  import ProgressFigure from '../../ProgressFigure.svelte';
  import Screen from '../../Screen.svelte';
  import StageHeader from '../../StageHeader.svelte';
  import Stats from '../../Stats.svelte';
  import { formatCount } from '../../format';
  import type { ReceiverSession } from '../../../flows/receiver.session.svelte';
  import { receiverRows } from '../../../flows/receiverRows';

  // recv-receiving (screens.md 3): mirror of send-sending. Figures arrive once per animation frame from the
  // session. "Finalising…" sits under the percent while the last file's close() runs (the only place it appears).
  interface Props {
    session: ReceiverSession;
  }
  let { session }: Props = $props();
  const s = $derived(session.state);
  const f = $derived(session.figures);
  const rows = $derived(receiverRows(session.entries, s));
  const doneCount = $derived(rows.filter((r) => r.status === 'done').length);
  const n = $derived(s.manifest?.fileCount ?? 0);
  const finalising = $derived(f.totalBytes > 0 && f.doneBytes >= f.totalBytes);
  const title = $derived(n === 1 ? 'Receiving 1 file' : `Receiving ${formatCount(n)} files`);
</script>

{#snippet stage()}
  <div class="head" data-reveal style:--i={0}>
    <StageHeader compact {title} />
  </div>
  <div class="figures" data-reveal style:--i={1}>
    <ProgressFigure percent={f.percent} {finalising} />
    <Stats
      role="r"
      doneBytes={f.doneBytes}
      totalBytes={f.totalBytes}
      bytesPerSec={f.bytesPerSec}
      secondsLeft={f.secondsLeft}
    />
  </div>
  <div class="actions" data-reveal style:--i={2}>
    <Button
      variant="ghost"
      onclick={() => {
        session.cancel();
      }}>Cancel</Button
    >
  </div>
{/snippet}
{#snippet object()}
  <FileList title="Files" meta="{formatCount(doneCount)} of {formatCount(rows.length)} done" {rows} />
{/snippet}

<Screen {stage} {object} />

<style>
  .head,
  .figures {
    display: grid;
    gap: var(--b-space-5);
  }
</style>
