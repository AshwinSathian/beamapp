// Everything the receiver screens read and call (SCR-RECEIVER). Holds the link key until the slot is claimed (the
// Router already stripped it from the address bar), the manifest rows the review shows, the live figures (percent,
// speed, time left; at most one write per animation frame) and the UI-only states the reducer has no phase for
// (reconnecting, close, toast). Components call these methods; the flow and deps do the network, worker and sinks
// (frontend.md 3).
import { receiveUrl } from '../app/router';
import { percentOf } from '../ui/figures';
import { rafLatch } from '../ui/rafLatch';
import { Meter } from './meter';
import { initialReceiverState, type ReceiverEvent, type ReceiverState } from './receiver';
import { ReceiverDeps, type Destination, type ReceiveEntry, type ReceiverDepsEnv } from './receiver.deps';
import { ReceiverFlow } from './receiver.svelte';
import type { Figures } from './sender.session.svelte';

const NO_FIGURES: Figures = { percent: 0, doneBytes: 0, totalBytes: 0, bytesPerSec: null, secondsLeft: null };
/** Named UI constant (screens.md recv-done-folder): how long to wait for window.close() before saying so. */
export const CLOSE_CHECK_MS = 150;

export type ReceiverSessionEnv = Omit<
  ReceiverDepsEnv,
  'kLink' | 'zipInstead' | 'onManifest' | 'onDestination' | 'onReconnecting'
> & {
  kLink: Uint8Array | null;
  /** The in-app browser the page runs in ("Instagram"), for the cannot-save copy; null when unknown. */
  inAppName: string | null;
  inAppBrowser: boolean;
  webrtc: boolean;
  /** Read-back verification needs WebAssembly (BLAKE3); the page's CSP may forbid it (Q66). */
  verifyAvailable: boolean;
};

export class ReceiverSession {
  flow: ReceiverFlow;
  reconnecting = $state(false);
  figures = $state<Figures>({ ...NO_FIGURES });
  elapsedSeconds = $state(0);
  toast = $state('');
  entries = $state<ReceiveEntry[]>([]);
  destination = $state<Destination | null>(null);
  /** A service worker can stream a zip, so the review may offer "Download as zip" next to a folder save. */
  canZip = $state(false);
  /** True when the tab did not close after Close (screens.md recv-closed). */
  closed = $state(false);
  readonly slotId: string;
  readonly inAppName: string | null;
  readonly origin: string;
  readonly verifyAvailable: boolean;
  #kLink: Uint8Array | null;
  #zip = false;
  #textOnly = false;
  #meter = new Meter();
  #startedAt = 0;
  #tick: ReturnType<typeof setInterval> | undefined;
  readonly #deps: ReceiverDeps;
  readonly #env: ReceiverSessionEnv;
  readonly #latch = rafLatch<Figures>((f) => {
    this.figures = f;
  });

  constructor(env: ReceiverSessionEnv) {
    this.#env = env;
    this.slotId = env.slotId;
    this.inAppName = env.inAppName;
    this.origin = env.origin;
    this.verifyAvailable = env.verifyAvailable;
    this.#kLink = env.kLink;
    this.#deps = new ReceiverDeps({
      ...env,
      kLink: () => this.#kLink?.slice() ?? null,
      zipInstead: () => this.#zip,
      onManifest: (entries, text, caps) => {
        this.entries = entries;
        this.#textOnly = text;
        this.canZip = caps.swStream;
      },
      onDestination: (d) => {
        this.destination = d;
      },
      onReconnecting: (on) => {
        this.reconnecting = on;
        this.#refresh();
      },
    });
    this.flow = this.#newFlow();
  }

  #newFlow(): ReceiverFlow {
    const e = this.#env;
    return new ReceiverFlow(
      initialReceiverState({
        slotId: e.slotId,
        linkValid: this.#kLink !== null,
        inAppBrowser: e.inAppBrowser,
        webrtcAvailable: e.webrtc,
      }),
      {
        run: (fx, dispatch) =>
          this.#deps.run(fx, (ev) => {
            this.#tap(ev);
            dispatch(ev);
          }),
      },
    );
  }

  get state(): ReceiverState {
    return this.flow.state;
  }
  get textOnly(): boolean {
    return this.#textOnly;
  }
  /** The full link with its key, for Copy link on the two "cannot receive here" screens (no claim was made). */
  get link(): string | null {
    return this.#kLink ? receiveUrl(this.#env.origin, this.slotId, this.#kLink) : null;
  }
  dispatch = (e: ReceiverEvent): void => {
    this.#tap(e);
    this.flow.dispatch(e);
  };

  // ---- user actions ----

  receive(): void {
    this.dispatch({ type: 'receive' });
  }
  cancel(): void {
    this.dispatch({ type: 'cancel' });
  }
  decline(): void {
    this.dispatch({ type: 'decline' });
  }
  /**
   * Save. Runs the picker synchronously inside the click (flow.dispatch drains its queue before returning and the
   * pickDestination effect calls the picker first, sinks.md 2): nothing awaits before this call.
   */
  save(verify: boolean, zip = false): void {
    this.#zip = zip;
    this.dispatch({ type: 'save', verify });
  }
  /** Close: browsers refuse to close tabs the user opened, so say so when the page is still there (screens.md). */
  close(): void {
    window.close();
    setTimeout(() => {
      if (document.visibilityState === 'visible') this.closed = true;
    }, CLOSE_CHECK_MS);
  }
  /** A claim that failed before it was used (host_offline, rate_limited) may be retried with the same link. */
  get canRetry(): boolean {
    return this.#kLink !== null && this.state.phase === 'failed' && this.state.receiverToken === null;
  }
  retry(): void {
    if (!this.canRetry) return;
    this.#stop();
    this.flow = this.#newFlow();
    this.receive();
  }

  // ---- internals ----

  #tap(e: ReceiverEvent): void {
    switch (e.type) {
      case 'claimed':
        // The slot is used: the key now lives only in the worker.
        this.#kLink?.fill(0);
        this.#kLink = null;
        break;
      case 'destinationReady':
        this.#startedAt = performance.now();
        this.#meter = new Meter();
        this.#tick ??= setInterval(() => {
          this.#refresh();
        }, 1000); // a stall must show without a progress event
        break;
      case 'progress':
        this.#meter.push(performance.now(), e.writtenBytes);
        this.#refresh(e.writtenBytes, e.totalBytes);
        break;
      case 'done':
        this.elapsedSeconds = Math.max(1, Math.round((performance.now() - this.#startedAt) / 1000));
        this.#stop();
        break;
      case 'error':
      case 'cancel':
      case 'decline':
      case 'denied':
      case 'peerLeft':
      case 'peerCancelled':
        this.#stop();
        break;
    }
  }
  #stop(): void {
    clearInterval(this.#tick);
    this.#tick = undefined;
  }
  #refresh(done = this.figures.doneBytes, total = this.figures.totalBytes): void {
    const m = this.#meter.read(performance.now(), total, this.reconnecting);
    this.#latch.push({ percent: percentOf(done, total), doneBytes: done, totalBytes: total, ...m });
  }
}
