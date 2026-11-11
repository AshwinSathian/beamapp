<script lang="ts">
  import { formatEta, formatProgress, formatSpeed } from './figures';

  // null speed / secondsLeft render "—" (the flow nulls them before 2 s of data, after 5 s idle, while reconnecting).
  interface Props {
    doneBytes: number;
    totalBytes: number;
    bytesPerSec: number | null;
    secondsLeft: number | null;
    role: 's' | 'r';
  }
  let { doneBytes, totalBytes, bytesPerSec, secondsLeft, role }: Props = $props();
</script>

<dl class="stats">
  <div>
    <dt>{role === 's' ? 'Sent' : 'Received'}</dt>
    <dd>{formatProgress(doneBytes, totalBytes)}</dd>
  </div>
  <div>
    <dt>Speed</dt>
    <dd>{formatSpeed(bytesPerSec)}</dd>
  </div>
  <div>
    <dt>Time left</dt>
    <dd>{formatEta(secondsLeft)}</dd>
  </div>
</dl>

<style>
  .stats {
    display: grid;
    grid-template-columns: repeat(3, auto);
    justify-content: start;
    gap: var(--b-space-2) var(--b-space-6);
    margin: 0;
  }
  @media (min-width: 600px) {
    .stats {
      column-gap: var(--b-space-10);
    }
  }
  .stats div {
    display: grid;
    gap: var(--b-space-1);
  }
  dt {
    font-size: var(--b-fs-meta);
    color: var(--b-text-3);
  }
  dd {
    margin: 0;
    white-space: nowrap;
    font-family: var(--b-font-figure);
    font-size: var(--b-fs-figure);
    font-weight: var(--b-weight-figure);
    font-variant-numeric: tabular-nums;
    color: var(--b-text);
  }
  /* Under 400px the progress pair takes its own row; speed and time left share the next. */
  @media (max-width: 399px) {
    .stats {
      grid-template-columns: repeat(2, auto);
    }
    .stats > div:first-child {
      grid-column: 1 / -1;
    }
  }
</style>
