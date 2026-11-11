<script lang="ts">
  // SCR-SENDER gallery (/?gallery&send=<state>): the sender screens in every state, driven through the real
  // reducer with fake deps (no network, no worker). Test builds only. The link is fixed so the QR is stable.
  import { SenderSession } from '../../flows/sender.session.svelte';
  import type { ErrorCode } from '../../flows/errors';
  import type { SenderEvent } from '../../flows/sender';
  import SendFrame from '../screens/send/SendFrame.svelte';

  const state = new URLSearchParams(location.search).get('send') ?? 'review'; // the view is chosen by the URL

  const hang = new Promise<never>(() => {});
  const noop = () => {};
  const file = (name: string, size: number): File => {
    const f = new File([], name);
    Object.defineProperty(f, 'size', { value: size });
    return f;
  };
  const session = new SenderSession({
    api: {
      createSlot: () =>
        Promise.resolve({
          slotId: 'k3Jw9Qe2Vt7LmP0aXs4rYb',
          senderToken: 'T',
          expiresAt: new Date(Date.now() + 892_000).toISOString(),
        }),
      turn: () => hang,
    },
    origin: location.origin,
    build: 'gallery',
    label: 'Chrome on macOS',
    webrtc: true,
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
    randomBytes: (n) => new Uint8Array(n).fill(7),
  });

  const SAS = ['🦊', '🌵', '🚲', '🍋', '🪁'];
  const d = (e: SenderEvent) => {
    session.flow.dispatch(e);
  };
  const TOTAL = 1_720_000_000;

  async function drive() {
    session.add([
      { file: file('Lisbon 2026 edit 4.mov', 1_710_000_000), path: 'Lisbon 2026 edit 4.mov' },
      { file: file('Apartment contract signed.pdf', 2_400_000), path: 'Apartment contract signed.pdf' },
      { file: file('IMG_2041.HEIC', 4_100_000), path: 'Photos/Alfama/IMG_2041.HEIC' },
    ]);
    if (state === 'home') {
      session.clear();
      return;
    }
    if (state === 'review') return;
    d({ type: 'share' });
    await new Promise((r) => setTimeout(r, 20)); // createSlot resolves
    if (state === 'sharing') return;
    d({ type: 'peerJoined' });
    if (state === 'opened') return;
    d({ type: 'peerInfo', label: 'Chrome on Android', sas: SAS });
    if (state === 'allow') return;
    d({ type: 'allow' });
    if (state === 'connecting') return;
    d({ type: 'connected', path: 'direct' });
    if (state === 'offering') return;
    d({ type: 'accepted' });
    const sent = (n: number) => ({
      type: 'progress' as const,
      sentBytes: n,
      ackedBytes: n,
      totalBytes: TOTAL,
    });
    d(sent(1_100_000_000));
    session.figures = {
      percent: 64,
      doneBytes: 1_100_000_000,
      totalBytes: TOTAL,
      bytesPerSec: 48_200_000,
      secondsLeft: 13,
    };
    if (state === 'sending') return;
    if (state === 'reconnecting') {
      session.reconnecting = true;
      session.figures = { ...session.figures, bytesPerSec: null, secondsLeft: null };
      return;
    }
    if (state === 'partial') d({ type: 'fileFailed', fileIdx: 0, reason: 'changed' });
    d(sent(TOTAL));
    d({ type: 'done' });
    session.elapsedSeconds = 38;
    if (state === 'error') {
      // not reached: errors are driven from a fresh session below
    }
  }
  async function driveError() {
    session.add([{ file: file('Lisbon 2026 edit 4.mov', 1_710_000_000), path: 'Lisbon 2026 edit 4.mov' }]);
    d({ type: 'share' });
    await new Promise((r) => setTimeout(r, 20));
    d({ type: 'peerJoined' });
    d({ type: 'peerInfo', label: 'Chrome on Android', sas: SAS });
    d({ type: 'allow' });
    const codes: Record<string, ErrorCode> = {
      'error-relay': 'connect_failed_relay_off',
      'error-rate': 'rate_limited',
    };
    d({ type: 'error', code: codes[state] ?? 'connect_failed' });
  }
  void (state.startsWith('error') ? driveError() : drive());
</script>

<SendFrame {session} onsignout={noop} onsignin={noop} />
