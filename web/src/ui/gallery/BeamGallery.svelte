<script lang="ts">
  // UI-BEAM gallery (/?gallery&beam): every state of BeamLine, PathTag, StageHeader, ProgressFigure, Stats and
  // ProgressRing. A separate view so the UI-FOUNDATION gallery baselines stay as they were.
  import BeamLine from '../BeamLine.svelte';
  import PathTag from '../PathTag.svelte';
  import StageHeader from '../StageHeader.svelte';
  import ProgressFigure from '../ProgressFigure.svelte';
  import Stats from '../Stats.svelte';
  import ProgressRing from '../ProgressRing.svelte';
  import Button from '../Button.svelte';

  const me = { name: 'This device', state: '3 files ready', node: 'beam' } as const;
  const them = { name: 'Chrome on Android', state: 'Receiving', node: 'present' } as const;

  let live = $state(0.04);
  let liveDone = $state(false);
  const livePct = $derived(Math.floor(live * 100));
</script>

<div class="gallery">
  <h1 class="t-title">Gallery: beam</h1>

  <section id="g-beamline" aria-labelledby="g-beamline-h">
    <h2 id="g-beamline-h" class="t-label">BeamLine</h2>

    <p class="t-meta">glint: waiting for the other device</p>
    <BeamLine
      from={me}
      to={{ name: 'No one yet', state: 'Share a link to connect', node: 'empty' }}
      track="glint"
      stage={{ text: 'Waiting', tone: 'quiet' }}
    />
    <p class="t-meta">glint: connecting</p>
    <BeamLine
      from={me}
      to={{ ...them, state: 'Allowed' }}
      track="glint"
      stage={{ text: 'Connecting…', tone: 'quiet' }}
    />
    <p class="t-meta">rest with a stored fill</p>
    <BeamLine
      from={me}
      to={{ ...them, state: 'Receiving' }}
      track="rest"
      progress={0.3}
      stage={{ text: 'Sending', tone: 'beam' }}
      path="relayed"
    />
    <p class="t-meta">fill, direct</p>
    <BeamLine
      from={{ ...me, state: '1.10 GB sent' }}
      to={them}
      track="fill"
      progress={0.64}
      valuetext="64%, 1.10 of 1.72 GB"
      stage={{ text: 'Sending', tone: 'beam' }}
      path="direct"
    />
    <p class="t-meta">fill, reconnecting (path hidden)</p>
    <BeamLine
      from={{ ...me, state: '1.10 GB sent' }}
      to={{ ...them, state: 'Reconnecting' }}
      track="fill"
      progress={0.64}
      valuetext="64%, paused, reconnecting"
      stage={{ text: 'Reconnecting…', tone: 'quiet' }}
    />
    <p class="t-meta">done</p>
    <BeamLine
      from={{ ...me, state: 'Sent' }}
      to={{ name: 'Chrome on Android', state: 'Received everything', node: 'beam' }}
      track="done"
      stage={{ text: 'Done', tone: 'beam' }}
      path="direct"
    />
    <p class="t-meta">error, fill frozen where it stopped</p>
    <BeamLine
      from={{ ...me, state: 'Stopped' }}
      to={{ name: 'Chrome on Android', state: 'Can’t save', node: 'error' }}
      track="error"
      progress={0.64}
      stage={{ text: 'Stopped at 64%', tone: 'error' }}
    />
    <p class="t-meta">long labels</p>
    <BeamLine
      from={{
        name: 'This device with a very long name indeed',
        state: 'Seven hundred and twelve files ready',
        node: 'beam',
      }}
      to={{
        name: 'Firefox on a Linux workstation in Lisbon',
        state: 'Waiting for the sender to allow',
        node: 'present',
      }}
      track="glint"
      stage={{ text: 'Connecting…', tone: 'quiet' }}
    />
  </section>

  <section id="g-live" aria-labelledby="g-live-h">
    <h2 id="g-live-h" class="t-label">Live fill (announces every 10%)</h2>
    <BeamLine
      from={me}
      to={liveDone ? { ...them, node: 'beam', state: 'Received everything' } : them}
      track={liveDone ? 'done' : 'fill'}
      progress={live}
      valuetext="{livePct}%"
      announce="{livePct} percent sent"
      stage={{ text: liveDone ? 'Done' : 'Sending', tone: 'beam' }}
      path="direct"
    />
    <div class="actions">
      <Button size="sm" onclick={() => (live = Math.min(0.99, live + 0.01))}>+1%</Button>
      <Button size="sm" onclick={() => (live = Math.min(0.99, live + 0.1))}>+10%</Button>
      <Button size="sm" onclick={() => (liveDone = true)}>Finish</Button>
    </div>
  </section>

  <section id="g-pathtag" aria-labelledby="g-pathtag-h">
    <h2 id="g-pathtag-h" class="t-label">PathTag</h2>
    <div class="row">
      <PathTag path="direct" />
      <PathTag path="relayed" />
    </div>
  </section>

  <section id="g-stage" aria-labelledby="g-stage-h">
    <h2 id="g-stage-h" class="t-label">StageHeader</h2>
    <div class="stack">
      <StageHeader
        title="Connecting to Chrome on Android"
        lead="Finding the fastest path between your devices. This usually takes a second or two."
        focusOnMount={false}
      />
    </div>
    <div class="stack">
      <StageHeader title="Sending to Chrome on Android" compact focusOnMount={false} />
    </div>
    <div class="stack" data-testid="focus-header">
      <StageHeader title="Focused on mount" lead="Read together with the heading." />
    </div>
  </section>

  <section id="g-figures" aria-labelledby="g-figures-h">
    <h2 id="g-figures-h" class="t-label">ProgressFigure and Stats</h2>
    <div class="stack">
      <ProgressFigure percent={64} />
      <Stats
        doneBytes={1_100_000_000}
        totalBytes={1_720_000_000}
        bytesPerSec={48_200_000}
        secondsLeft={13}
        role="s"
      />
    </div>
    <div class="stack">
      <ProgressFigure percent={31} />
      <Stats
        doneBytes={535_000_000}
        totalBytes={1_720_000_000}
        bytesPerSec={null}
        secondsLeft={null}
        role="r"
      />
    </div>
    <div class="stack">
      <ProgressFigure percent={99} finalising />
      <Stats
        doneBytes={1_720_000_000}
        totalBytes={1_720_000_000}
        bytesPerSec={1_040_000_000}
        secondsLeft={4360}
        role="r"
      />
    </div>
  </section>

  <section id="g-ring" aria-labelledby="g-ring-h">
    <h2 id="g-ring-h" class="t-label">ProgressRing (not used by any screen)</h2>
    <div class="row">
      <ProgressRing value={0} label="Ring 0 percent" />
      <ProgressRing value={0.64} label="Ring 64 percent" />
      <ProgressRing value={1} label="Ring 100 percent" />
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
  /* BeamLine is a full-bleed header strip; inside the gallery it only needs to fit the column. */
  section :global(.beamline) {
    padding-inline: 0;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--b-space-4);
    align-items: center;
  }
  .stack {
    display: grid;
    gap: var(--b-space-5);
    justify-items: start;
  }
</style>
