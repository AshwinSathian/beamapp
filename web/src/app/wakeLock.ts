// Screen Wake Lock (frontend.md 6): requested when sending or receiving starts, re-requested when the page becomes
// visible again (the browser drops the lock when the tab is hidden), released on done. Failure is silent: the
// "Keep this screen open" banner is the fallback.
export interface WakeLockSentinelLike {
  release(): Promise<void>;
}
export interface WakeLockHost {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}
export interface VisibilityHost {
  readonly visibilityState: string;
  addEventListener(type: 'visibilitychange', cb: () => void): void;
  removeEventListener(type: 'visibilitychange', cb: () => void): void;
}

export class WakeLockHolder {
  #sentinel: WakeLockSentinelLike | undefined;
  #want = false;
  #busy = false;
  readonly #onVisible = () => {
    if (this.#want && this.doc.visibilityState === 'visible') void this.#take();
  };

  constructor(
    private readonly host: WakeLockHost | undefined,
    private readonly doc: VisibilityHost,
  ) {}

  acquire(): void {
    if (this.#want) return;
    this.#want = true;
    this.doc.addEventListener('visibilitychange', this.#onVisible);
    void this.#take();
  }

  release(): void {
    this.#want = false;
    this.doc.removeEventListener('visibilitychange', this.#onVisible);
    const s = this.#sentinel;
    this.#sentinel = undefined;
    void s?.release().catch(() => undefined);
  }

  async #take(): Promise<void> {
    if (!this.host || this.#busy) return;
    this.#busy = true;
    try {
      const s = await this.host.request('screen');
      if (this.#want) this.#sentinel = s;
      else void s.release().catch(() => undefined); // released while the request was in flight
    } catch {
      // denied (battery saver, hidden tab): the banner covers it
    } finally {
      this.#busy = false;
    }
  }
}
