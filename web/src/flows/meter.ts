// Speed and time-left for Stats (copy.md 2, screens.md 5). Pure: the caller passes the clock.
// Speed is bytes over the last `etaWindowMs`; time left is null until 2 s of data and after 5 s without bytes (stall).
import { P } from '../engine/params';

export const MIN_DATA_MS = 2000;
export const STALL_MS = 5000;

export class Meter {
  #samples: { t: number; b: number }[] = [];
  #first = -1;
  #lastMove = -1;

  push(now: number, bytes: number): void {
    if (this.#first < 0) this.#first = now;
    const last = this.#samples[this.#samples.length - 1];
    if (!last || bytes > last.b) this.#lastMove = now;
    if (last && last.t === now) last.b = bytes;
    else this.#samples.push({ t: now, b: bytes });
    const cutoff = now - P.transfer.etaWindowMs;
    while (this.#samples.length > 2 && (this.#samples[1] as { t: number }).t <= cutoff) this.#samples.shift();
  }

  /** `paused` (reconnecting) nulls both. */
  read(
    now: number,
    totalBytes: number,
    paused = false,
  ): { bytesPerSec: number | null; secondsLeft: number | null } {
    const none = { bytesPerSec: null, secondsLeft: null };
    const s = this.#samples;
    if (paused || s.length < 2 || this.#first < 0) return none;
    const a = s[0] as { t: number; b: number };
    const b = s[s.length - 1] as { t: number; b: number };
    const span = (now > b.t ? now : b.t) - a.t; // idle time decays the speed towards its true value
    if (span <= 0) return none;
    const speed = (b.b - a.b) / (span / 1000);
    const stalled = now - this.#lastMove > STALL_MS;
    const warm = now - this.#first >= MIN_DATA_MS;
    const left = totalBytes - b.b;
    return {
      bytesPerSec: speed,
      secondsLeft: warm && !stalled && speed > 0 && left >= 0 ? Math.ceil(left / speed) : null,
    };
  }
}
