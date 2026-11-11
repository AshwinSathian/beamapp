<script lang="ts">
  // UI-FILES gallery (/?gallery&files): DropZone, FilePicker, FileList/FileRow, SizeBadge and Facts in every
  // state. A separate view so the earlier gallery baselines stay as they were. File names here are made up.
  import DropZone from '../DropZone.svelte';
  import FilePicker from '../FilePicker.svelte';
  import FileList from '../FileList.svelte';
  import Facts from '../Facts.svelte';
  import SizeBadge from '../SizeBadge.svelte';
  import Button from '../Button.svelte';
  import { readDropped, type Dropped, type FilePickerApi, type Picked } from '../dropEntries';
  import type { FileRowData } from '../fileList';
  import { formatSize } from '../format';
  import { P } from '../../engine/params';

  const noop = () => {};
  let picker: FilePickerApi | undefined = $state();
  let picked = $state('Nothing chosen yet');
  const summarise = (p: Picked[]) =>
    (picked = `Chosen ${p.length} files, ${p.filter((x) => x.path.includes('/')).length} in folders`);

  let zone = $state<'idle' | 'reading' | 'error'>('idle');
  let readCount = $state(0);
  let unreadable = $state<FileRowData[]>([]);
  let dropResult = $state('Nothing dropped yet');
  async function onfiles(d: Dropped) {
    zone = 'reading';
    const r = await readDropped(d, { limit: P.manifest.maxEntries, onCount: (n) => (readCount = n) });
    zone = r.truncated ? 'error' : 'idle';
    dropResult = `Dropped ${r.files.length} files, ${r.emptyDirs.length} empty folders`;
    unreadable = r.unreadable.map((path, id) => ({
      id,
      name: path.split('/').at(-1) ?? path,
      ...(path.includes('/') && { path: path.slice(0, path.lastIndexOf('/')) }),
      size: 0,
      status: 'failed' as const,
      reason: 'Couldn’t be read', // copy.md files.unreadable
    }));
  }

  const idle: FileRowData[] = [
    { id: 1, name: 'Lisbon 2026 edit 4.mov', size: 1_710_000_000, status: 'idle' },
    { id: 2, name: 'Apartment contract signed.pdf', size: 2_400_000, status: 'idle' },
    { id: 3, name: 'IMG_2041.HEIC', path: 'Photos/Alfama', size: 4_100_000, status: 'idle' },
    {
      id: 4,
      name: 'An extremely long file name that will never fit on a phone screen at all, final version 2.pdf',
      size: 812,
      status: 'idle',
    },
    { id: 5, name: 'README', size: 0, status: 'idle' },
  ];
  const sending: FileRowData[] = [
    { id: 1, name: 'Apartment contract signed.pdf', size: 2_400_000, status: 'done' },
    { id: 2, name: 'Lisbon 2026 edit 4.mov', size: 1_710_000_000, status: 'active', progress: 0.64 },
    { id: 3, name: 'IMG_2041.HEIC', path: 'Photos/Alfama', size: 4_100_000, status: 'queued' },
    { id: 4, name: 'notes.txt', size: 1200, status: 'failed', reason: 'Changed while sending' },
  ];

  const BIG = 2500;
  let active = $state(-1);
  const big = $derived<FileRowData[]>(
    Array.from({ length: BIG }, (_, i) => ({
      id: i,
      name: `file ${i + 1}.dat`,
      size: 1000 + i,
      status: active < 0 ? 'idle' : i < active ? 'done' : i === active ? 'active' : 'queued',
      progress: 0.5,
    })),
  );
  // copy.md recv.fact.*
  const facts = [
    { icon: 'link', title: 'This link works once', body: 'After you open it, no one else can use it.' },
    {
      icon: 'lock',
      title: 'Nothing is stored online',
      body: 'The files never sit on a server, so both of you need to stay on the page.',
    },
    {
      icon: 'check',
      title: 'Every byte is checked',
      body: 'What arrives is exactly what was sent, or you’re told it isn’t.',
    },
  ] as const;
</script>

<div class="gallery">
  <h1 class="t-title">Gallery: files</h1>

  <section id="g-drop" aria-labelledby="g-drop-h">
    <h2 id="g-drop-h" class="t-label">DropZone</h2>
    <p class="t-meta">idle, then over (forced), reading, error</p>
    <div class="grid">
      <DropZone state="idle" onfiles={noop} />
      <DropZone state="over" count={3} onfiles={noop} />
      <DropZone state="reading" count={1280} onfiles={noop} />
      <DropZone
        state="error"
        message="That’s more than 100,000 items. Send a smaller folder, or zip it first."
        onfiles={noop}
      />
    </div>
  </section>

  <section id="g-live-drop" aria-labelledby="g-live-drop-h">
    <h2 id="g-live-drop-h" class="t-label">Live drop target (drag anything over the window)</h2>
    <DropZone state={zone} count={readCount} message="Too many items." {onfiles} />
    <p class="t-meta" data-testid="drop-result">{dropResult}</p>
    {#if unreadable.length}<FileList title="Files" meta="{unreadable.length} failed" rows={unreadable} />{/if}
  </section>

  <section id="g-picker" aria-labelledby="g-picker-h">
    <h2 id="g-picker-h" class="t-label">FilePicker</h2>
    <FilePicker bind:this={picker} onpick={summarise} />
    <div class="actions">
      <Button variant="primary" icon="file" onclick={() => picker?.openFiles()}>Choose files</Button>
      <Button icon="folder" onclick={() => picker?.openFolder()}>Choose a folder</Button>
    </div>
    <p class="t-meta" data-testid="pick-result">{picked}</p>
  </section>

  <section id="g-list" aria-labelledby="g-list-h">
    <h2 id="g-list-h" class="t-label">FileList and FileRow</h2>
    <FileList title="Files" meta={formatSize(1_720_000_000)} metaIsSize rows={idle} />
    <FileList title="Files" meta="1 of 4 done" rows={sending} />
  </section>

  <section id="g-big" aria-labelledby="g-big-h">
    <h2 id="g-big-h" class="t-label">Windowed list ({BIG} rows)</h2>
    <div class="actions">
      <Button size="sm" onclick={() => (active = -1)}>Before sending</Button>
      <Button size="sm" onclick={() => (active = 1000)}>Active row 1,000</Button>
      <Button size="sm" onclick={() => (active = BIG - 1)}>Active last row</Button>
    </div>
    <FileList title="Files" meta="{BIG.toLocaleString('en')} files" rows={big} />
  </section>

  <section id="g-size" aria-labelledby="g-size-h">
    <h2 id="g-size-h" class="t-label">SizeBadge</h2>
    <div class="row">
      <SizeBadge bytes={812} /><SizeBadge bytes={2_400_000} /><SizeBadge bytes={1_710_000_000} />
    </div>
  </section>

  <section id="g-facts" aria-labelledby="g-facts-h">
    <h2 id="g-facts-h" class="t-label">Facts</h2>
    <Facts items={[...facts]} panel />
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
  .grid {
    display: grid;
    gap: var(--b-space-4);
  }
  @media (min-width: 960px) {
    .grid {
      grid-template-columns: 1fr 1fr;
    }
  }
  /* The zone is hidden on coarse pointers; the gallery keeps it so the states can be reviewed. */
  .row {
    display: flex;
    gap: var(--b-space-6);
  }
</style>
