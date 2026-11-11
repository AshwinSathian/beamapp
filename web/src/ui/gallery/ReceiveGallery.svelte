<script lang="ts">
  // SCR-RECEIVER gallery (/?gallery&recv=<state>): the receiver screens in every state, driven through the real
  // reducer with fake deps (no network, no worker, no sinks). Test builds only.
  import { ReceiverSession } from '../../flows/receiver.session.svelte';
  import type { ReceiverEvent } from '../../flows/receiver';
  import type { ReceiveEntry } from '../../flows/receiver.deps';
  import type { SinkKind } from '../../sinks/select';
  import ReceiveFrame from '../screens/receive/ReceiveFrame.svelte';

  const state = new URLSearchParams(location.search).get('recv') ?? 'landing'; // the view is chosen by the URL

  const hang = new Promise<never>(() => {});
  const noop = () => {};
  const ENTRIES: ReceiveEntry[] = [
    { i: 0, kind: 'file', name: 'Lisbon 2026 edit 4.mov', size: 1_710_000_000 },
    { i: 1, kind: 'file', name: 'Apartment contract signed.pdf', size: 2_400_000 },
    { i: 2, kind: 'file', name: 'IMG_2041.HEIC', dir: 'Photos/Alfama', size: 4_100_000 },
  ];
  const TOTAL = 1_716_500_000;
  const SAS = ['🦊', '🌵', '🚲', '🍋', '🪁'];
  const LABEL = ['text', 'error-expired'].includes(state) ? 'Safari on iPhone' : 'Chrome on Windows'; // the prototype's phone states
  const inApp = state === 'in-app';

  const session = new ReceiverSession({
    api: { claim: () => hang, turn: () => hang }, // every state is driven by events below
    origin: location.origin,
    build: 'gallery',
    label: LABEL,
    slotId: 'k3Jw9Qe2Vt7LmP0aXs4rYb',
    kLink: state === 'link-invalid' ? null : new Uint8Array(16).fill(7),
    inAppName: inApp ? 'Instagram' : null,
    inAppBrowser: inApp,
    webrtc: true,
    verifyAvailable: state === 'review-verify' || state === 'done-folder-checked', // the feature is off in production (Q66)
    history: { replaceState: noop, pushState: noop },
    newWorker: () => ({
      rpc: { call: () => hang, emit: noop, on: noop, close: noop } as never,
      terminate: noop,
    }),
    newSignalling: () => {
      throw new Error('gallery');
    },
    newPeer: () => ({
      handleSignal: () => hang,
      start: () => hang,
      channel: hang,
      onPath: noop,
      onRebuilt: noop,
      onError: noop,
      close: noop,
    }),
    wakeLock: { acquire: noop, release: noop },
    caps: () => hang,
    sinks: {
      pickSaveFile: () => hang,
      pickDirectory: () => hang,
      openStream: () => hang,
      download: noop,
      ios: false,
      now: () => new Date(2026, 10, 11, 9, 5),
    },
  });
  // Through session.dispatch so the production side effects apply (claimed wipes the link key, so connect_failed
  // shows what production shows). Progress and destinationReady only feed the meter and its 1 s timer: the
  // figures below are fixed, so those two skip the session.
  const d = (e: ReceiverEvent) => {
    if (e.type === 'progress' || e.type === 'destinationReady') session.flow.dispatch(e);
    else session.dispatch(e);
  };
  const summary = (kind: SinkKind, files = ENTRIES, total = TOTAL) => ({
    fileCount: files.length,
    dirCount: 0,
    totalBytes: total,
    maxFileBytes: Math.max(...files.map((f) => f.size)),
    sink: { kind },
  });
  const written = (n: number) => {
    d({ type: 'progress', writtenBytes: n, totalBytes: TOTAL });
  };

  /** Up to the review with the given sink. */
  function toReview(kind: SinkKind, files = ENTRIES) {
    d({ type: 'receive' });
    d({ type: 'claimed', receiverToken: 'T' });
    d({ type: 'peerInfo', label: 'Chrome on Android', sas: SAS });
    d({ type: 'allowed' });
    d({ type: 'connected', path: 'direct' });
    session.entries = files;
    session.canZip = kind === 'fsa-dir';
    d({
      type: 'manifest',
      summary: summary(
        kind,
        files,
        files.reduce((n, f) => n + f.size, 0),
      ),
    });
  }
  function toReceiving(kind: SinkKind, verify = false) {
    toReview(kind);
    d({ type: 'save', verify });
    d({ type: 'destinationReady' });
    written(530_000_000);
    session.figures = {
      percent: 31,
      doneBytes: 530_000_000,
      totalBytes: TOTAL,
      bytesPerSec: 11_600_000,
      secondsLeft: 124,
    };
  }
  function toDone(kind: SinkKind, dest: { kind: SinkKind; folder?: string }, verify = false) {
    toReceiving(kind, verify);
    for (const f of ENTRIES) d({ type: 'fileDone', fileIdx: f.i });
    written(TOTAL);
    session.destination = dest;
    d({ type: 'done' });
  }

  function drive() {
    switch (state) {
      case 'landing':
      case 'link-invalid':
      case 'in-app':
        return;
      case 'claiming':
        d({ type: 'receive' });
        return;
      case 'connecting-keys':
        d({ type: 'receive' });
        d({ type: 'claimed', receiverToken: 'T' });
        return;
      case 'waiting':
        d({ type: 'receive' });
        d({ type: 'claimed', receiverToken: 'T' });
        d({ type: 'peerInfo', label: 'Chrome on Android', sas: SAS });
        return;
      case 'review':
        toReview('fsa-dir');
        return;
      case 'review-verify':
        toReview('fsa-dir');
        return;
      case 'review-file':
        toReview('fsa-file', [ENTRIES[0] as ReceiveEntry]);
        return;
      case 'review-download':
        toReview('sw-zip');
        return;
      case 'review-blocked':
        toReview('fsa-dir');
        d({ type: 'save', verify: false });
        d({ type: 'folderBlocked' });
        return;
      case 'receiving':
        toReceiving('fsa-dir');
        return;
      case 'receiving-relayed':
        toReceiving('fsa-dir');
        d({ type: 'path', path: 'relayed' });
        return;
      case 'reconnecting':
        toReceiving('fsa-dir');
        session.reconnecting = true;
        session.figures = { ...session.figures, bytesPerSec: null, secondsLeft: null };
        return;
      case 'done-folder':
        toDone('fsa-dir', { kind: 'fsa-dir', folder: 'Downloads/Lisbon' });
        return;
      case 'done-folder-checked':
        toReview('fsa-dir');
        d({ type: 'save', verify: true });
        d({ type: 'destinationReady' });
        for (const f of ENTRIES) d({ type: 'fileDone', fileIdx: f.i });
        written(TOTAL);
        session.destination = { kind: 'fsa-dir', folder: 'Downloads/Lisbon' };
        d({ type: 'done' });
        for (const f of ENTRIES) d({ type: 'verified', fileIdx: f.i, ok: true });
        return;
      case 'cancel-partial': // cancelled after the first file was saved to the folder
        toReceiving('fsa-dir');
        d({ type: 'fileDone', fileIdx: 0 });
        session.destination = { kind: 'fsa-dir', folder: 'Downloads/Lisbon' };
        d({ type: 'cancel' });
        return;
      case 'cancel-none':
        toReview('fsa-dir');
        d({ type: 'save', verify: false });
        d({ type: 'destinationReady' });
        d({ type: 'cancel' });
        return;
      case 'closed-partial': // done with one failed file, then Close that could not close the tab
        toReceiving('fsa-dir');
        d({ type: 'fileDone', fileIdx: 0 });
        d({ type: 'fileFailed', fileIdx: 1, reason: 'write_failed' });
        d({ type: 'fileDone', fileIdx: 2 });
        written(TOTAL);
        session.destination = { kind: 'fsa-dir', folder: 'Downloads/Lisbon' };
        d({ type: 'done' });
        session.closed = true;
        return;
      case 'closed-error':
        toReceiving('fsa-dir');
        d({ type: 'error', code: 'disk_full' });
        session.closed = true;
        return;
      case 'done-download':
        toDone('sw-zip', { kind: 'sw-zip' });
        return;
      case 'closed':
        toDone('sw-zip', { kind: 'sw-zip' });
        session.closed = true;
        return;
      case 'text':
        d({ type: 'receive' });
        d({ type: 'claimed', receiverToken: 'T' });
        d({ type: 'peerInfo', label: 'Chrome on Android', sas: SAS });
        d({ type: 'allowed' });
        d({ type: 'connected', path: 'direct' });
        d({
          type: 'manifest',
          summary: { fileCount: 0, dirCount: 0, totalBytes: 0, maxFileBytes: 0, sink: { kind: 'blob' } },
        });
        d({
          type: 'text',
          body: 'Wi-Fi: Casa Alfama\nPassword: verde-sardinha-42\n\nDoor code is 1708, buzzer on the left.',
        });
        d({ type: 'done' });
        return;
      case 'declined':
        toReview('fsa-dir');
        d({ type: 'decline' });
        return;
      case 'error-expired':
        d({ type: 'receive' });
        d({ type: 'error', code: 'slot_expired' });
        return;
      case 'error-disk':
        toReceiving('fsa-dir');
        d({ type: 'fileDone', fileIdx: 0 });
        written(1_000_000_000);
        d({ type: 'error', code: 'disk_full' });
        return;
      case 'error-peer-left':
        toReceiving('fsa-dir');
        d({ type: 'peerLeft' });
        return;
      case 'error-connect':
        d({ type: 'receive' });
        d({ type: 'claimed', receiverToken: 'T' });
        d({ type: 'peerInfo', label: 'Chrome on Android', sas: SAS });
        d({ type: 'allowed' });
        d({ type: 'error', code: 'connect_failed' });
        return;
      case 'error-too-large':
        toReview('fsa-dir');
        d({ type: 'error', code: 'too_large_for_browser' });
        return;
    }
  }
  drive();
</script>

<ReceiveFrame {session} label={LABEL} />
