<script lang="ts">
  import Button from '../../Button.svelte';
  import Dialog from '../../Dialog.svelte';
  import FileList from '../../FileList.svelte';
  import ProgressFigure from '../../ProgressFigure.svelte';
  import Screen from '../../Screen.svelte';
  import StageHeader from '../../StageHeader.svelte';
  import Stats from '../../Stats.svelte';
  import { formatCount } from '../../format';
  import { senderRows } from '../../../flows/senderRows';
  import type { SenderSession } from '../../../flows/sender.session.svelte';

  // send-sending / send-reconnecting (screens.md 2). Figures arrive once per animation frame from the session;
  // the percent is derived from bytes there. Cancel asks first (send.sending.cancelConfirm).
  interface Props {
    session: SenderSession;
  }
  let { session }: Props = $props();
  const s = $derived(session.state);
  const f = $derived(session.figures);
  const files = $derived(session.fileItems);
  const rows = $derived(senderRows(files, 'sending', s.progress, s.failedFiles));
  const doneCount = $derived(rows.filter((r) => r.status === 'done').length);
  let confirming = $state(false);
</script>

<Screen>
  {#snippet stage()}
    <div class="head" data-reveal style:--i={0}>
      <StageHeader compact title={'Sending to {device}'} device={s.peer?.label ?? ''} />
    </div>
    <div class="figures" data-reveal style:--i={1}>
      <ProgressFigure percent={f.percent} />
      <Stats
        role="s"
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
          confirming = true;
        }}>Cancel</Button
      >
    </div>
  {/snippet}
  {#snippet object()}
    <FileList title="Files" meta="{formatCount(doneCount)} of {formatCount(rows.length)} done" {rows} />
  {/snippet}
</Screen>

<Dialog
  open={confirming}
  title="Stop sending?"
  focus="safe"
  onescape={() => {
    confirming = false;
  }}
>
  <p>What’s already arrived stays on their device.</p>
  {#snippet actions()}
    <Button
      variant="secondary"
      onclick={() => {
        confirming = false;
      }}>Keep sending</Button
    >
    <Button
      variant="danger"
      onclick={() => {
        confirming = false;
        session.dispatch({ type: 'cancel' });
      }}>Stop sending</Button
    >
  {/snippet}
</Dialog>

<style>
  .head,
  .figures {
    display: grid;
    gap: var(--b-space-5);
  }
</style>
