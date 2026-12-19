// Everything the sender screens read and call (SCR-SENDER). Holds the picked File objects (the reducer only sees
// paths and sizes), the live figures (percent, speed, time left; at most one write per animation frame) and the
// UI-only states the reducer has no phase for (reconnecting, reading a drop, toast). Components call these methods;
// the flow and deps do the network and worker work (frontend.md 3).
import { refusedPaths, sendablePath } from '../engine/names';
import { P } from '../engine/params';
import { percentOf } from '../ui/figures';
import { readDropped, type Dropped, type Picked } from '../ui/dropEntries';
import { rafLatch } from '../ui/rafLatch';
import { Meter } from './meter';
import { peerDeclined, type PickedItem, type SenderEvent } from './sender';
import { SenderDeps, type SenderDepsEnv } from './sender.deps';
import { SenderFlow } from './sender.svelte';

export interface Figures {
  percent: number;
  doneBytes: number;
  totalBytes: number;
  bytesPerSec: number | null;
  secondsLeft: number | null;
}
const NO_FIGURES: Figures = { percent: 0, doneBytes: 0, totalBytes: 0, bytesPerSec: null, secondsLeft: null };

type Env = Omit<SenderDepsEnv, 'selection' | 'onReconnecting'>;

/** Appends the paths not listed yet. */
function merge(list: string[], more: string[]): string[] {
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a local lookup, not state
  const listed = new Set(list);
  const out = [...list];
  for (const p of more) {
    if (listed.has(p)) continue;
    listed.add(p);
    out.push(p);
  }
  return out;
}

export class SenderSession {
  readonly flow: SenderFlow;
  reconnecting = $state(false);
  figures = $state<Figures>({ ...NO_FIGURES });
  /** Seconds the transfer took, for the done screen. */
  elapsedSeconds = $state(0);
  toast = $state('');
  /** Files the browser would not hand over (Q57): shown as failed rows, never sent. */
  unreadable = $state<string[]>([]);
  /** Readable files left out because the receiver would refuse their path (FIX-NAMES-SEND): copy files.unsendable. */
  unsendable = $state<string[]>([]);
  tooMany = $state(false);
  /** Items read so far while a drop is being read, else null. */
  reading = $state<number | null>(null);
  #files: File[] = [];
  #paths: string[] = [];
  /** The picked path of each file before sendablePath: what a re-pick of the same file is recognised by. */
  #raw: string[] = [];
  #dirs: string[] = [];
  #text: string | undefined;
  #sizes: number[] = [];
  #denied = false;
  readonly #deps: SenderDeps;
  #meter = new Meter();
  #startedAt = 0;
  #tick: ReturnType<typeof setInterval> | undefined;
  readonly #latch = rafLatch<Figures>((f) => {
    this.figures = f;
  });

  constructor(env: Env) {
    const deps = (this.#deps = new SenderDeps({
      ...env,
      selection: () => ({
        files: this.#files,
        paths: this.#paths,
        dirs: this.#dirs,
        ...(this.#text !== undefined && { text: this.#text }),
      }),
      onReconnecting: (on) => {
        this.reconnecting = on;
        this.#refresh();
      },
    }));
    this.flow = new SenderFlow({
      run: (fx, dispatch) =>
        deps.run(fx, (e) => {
          this.#tap(e);
          dispatch(e);
        }),
    });
  }

  get state() {
    return this.flow.state;
  }
  /** True when the receiver declined the offer: nothing was sent (copy.md 7 cancelled_by_peer). */
  get declined(): boolean {
    return peerDeclined(this.flow.state.error, this.flow.failedFrom);
  }
  dispatch = (e: SenderEvent): void => {
    this.#tap(e);
    this.flow.dispatch(e);
  };
  /** The page is going away: stop a live send and free its slot now (frontend.md, leaving the sender page). */
  leave(): void {
    this.dispatch({ type: 'cancel' });
    this.#deps.leave();
  }

  // ---- selection ----

  /** Entries left before manifest.maxEntries (DropZone reads at most this many). */
  get room(): number {
    return Math.max(0, P.manifest.maxEntries - this.#files.length - this.#dirs.length);
  }
  add(picked: Picked[], emptyDirs: string[] = [], unreadable: string[] = [], truncated = false): void {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a local lookup, not state
    const seen = new Set(this.#raw);
    // A path no manifest can carry is a failed row, not a failed transfer (audit E3).
    const unsendable: string[] = [];
    for (const p of picked) {
      const path = sendablePath(p.path);
      if (path === null) unsendable.push(p.path);
      if (
        path === null ||
        seen.has(p.path) ||
        this.#files.length + this.#dirs.length >= P.manifest.maxEntries
      )
        continue;
      seen.add(p.path);
      this.#files.push(p.file);
      this.#paths.push(path);
      this.#raw.push(p.path);
      this.#sizes.push(p.file.size);
    }
    for (const raw of emptyDirs) {
      const d = sendablePath(raw);
      if (d === null) unsendable.push(raw);
      else if (!this.#dirs.includes(d) && this.#files.length + this.#dirs.length < P.manifest.maxEntries) {
        this.#dirs.push(d);
      }
    }
    // A name that only clashes once the receiver folds and sanitises it would fail the whole transfer there.
    const refused = refusedPaths(this.#paths, this.#dirs);
    if (refused.files.length || refused.dirs.length) {
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a local lookup, not state
      const bad = new Set(refused.files);
      unsendable.push(...refused.files.map((i) => this.#raw[i] as string));
      unsendable.push(...refused.dirs.map((i) => this.#dirs[i] as string));
      const keep = (_: unknown, i: number) => !bad.has(i);
      this.#files = this.#files.filter(keep);
      this.#paths = this.#paths.filter(keep);
      this.#raw = this.#raw.filter(keep);
      this.#sizes = this.#sizes.filter(keep);
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a local lookup, not state
      const badDirs = new Set(refused.dirs);
      this.#dirs = this.#dirs.filter((_, i) => !badDirs.has(i));
    }
    this.unreadable = merge(this.unreadable, unreadable);
    this.unsendable = merge(this.unsendable, unsendable);
    this.tooMany = truncated;
    this.#text = undefined;
    this.#sync();
  }
  /** A drop: entries were collected synchronously in the handler; the walk happens here (Q55). */
  async drop(d: Dropped): Promise<void> {
    this.reading = 0;
    this.tooMany = false;
    try {
      const r = await readDropped(d, {
        limit: this.room,
        onCount: (n) => {
          this.reading = n;
        },
      });
      this.add(r.files, r.emptyDirs, r.unreadable, r.truncated);
    } catch {
      // the browser refused the whole drop: nothing was added, the zone returns to idle
    } finally {
      this.reading = null;
    }
  }
  setText(text: string): void {
    this.#text = text;
    this.#files = [];
    this.#paths = [];
    this.#raw = [];
    this.#dirs = [];
    this.#sizes = [];
    this.flow.dispatch({ type: 'pick', items: [], text });
  }
  clear(): void {
    this.#forget();
    this.flow.dispatch({ type: 'clear' });
  }
  share(): void {
    this.dispatch({ type: 'share' });
  }
  /** Files only, in manifest order (fileIdx k is `files[k]`). */
  get fileItems(): PickedItem[] {
    // read through the flow state (reactive); the File arrays here are plain
    return this.flow.state.items.filter((i) => i.kind === 'file');
  }
  get dirCount(): number {
    return this.flow.state.items.length - this.fileItems.length;
  }

  // ---- user actions that end a send ----

  deny(): void {
    this.#denied = true;
    this.dispatch({ type: 'deny' });
  }
  /** Cancelled phase is transient: Deny returns to the review with the files (toast), Cancel/Stop to the start. */
  settleCancelled(): void {
    const denied = this.#denied;
    this.#denied = false;
    const keep = denied ? this.#snapshot() : undefined;
    this.flow.dispatch({ type: 'reset' });
    this.#forget();
    if (keep) this.#restore(keep);
    this.toast = denied ? 'Denied. That link no longer works.' : 'Stopped';
  }
  /** Back to the review with the same files (Try again, Send again). */
  again(): void {
    const keep = this.#snapshot();
    this.flow.dispatch({ type: 'reset' });
    this.#forget();
    this.#restore(keep);
  }
  /** Start over with nothing picked (Start over, Send more, Done). */
  startOver(): void {
    this.flow.dispatch({ type: 'reset' });
    this.flow.dispatch({ type: 'clear' }); // reset is only legal after a terminal phase, clear only in pick
    this.#forget();
  }
  /** Partial: a new send with only the files that failed (screens.md send-partial). */
  retryFailed(): void {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a local lookup, not state
    const failed = new Set(this.state.failedFiles.map((f) => f.fileIdx));
    const keep = this.#snapshot();
    const only = {
      files: keep.files.filter((_, i) => failed.has(i)),
      paths: keep.paths.filter((_, i) => failed.has(i)),
      raw: keep.raw.filter((_, i) => failed.has(i)),
    };
    this.flow.dispatch({ type: 'reset' });
    this.#forget();
    this.#restore({ ...only, dirs: [], text: undefined });
  }

  // ---- internals ----

  #snapshot() {
    return {
      files: [...this.#files],
      paths: [...this.#paths],
      raw: [...this.#raw],
      dirs: [...this.#dirs],
      text: this.#text,
    };
  }
  #restore(s: { files: File[]; paths: string[]; raw: string[]; dirs: string[]; text: string | undefined }) {
    this.#files = s.files;
    this.#paths = s.paths;
    this.#raw = s.raw;
    this.#dirs = s.dirs;
    this.#sizes = s.files.map((f) => f.size);
    this.#text = s.text;
    if (s.text !== undefined) this.flow.dispatch({ type: 'pick', items: [], text: s.text });
    else this.#sync();
  }
  #forget() {
    this.#files = [];
    this.#paths = [];
    this.#raw = [];
    this.#dirs = [];
    this.#sizes = [];
    this.#text = undefined;
    this.unreadable = [];
    this.unsendable = [];
    this.tooMany = false;
    this.figures = { ...NO_FIGURES };
    this.#meter = new Meter();
  }
  #sync() {
    const items: PickedItem[] = [
      ...this.#paths.map((path, i) => ({ path, kind: 'file' as const, size: this.#sizes[i] ?? 0 })),
      ...this.#dirs.map((path) => ({ path, kind: 'dir' as const, size: 0 })),
    ];
    this.flow.dispatch({ type: 'pick', items });
  }

  #tap(e: SenderEvent): void {
    switch (e.type) {
      case 'accepted':
        this.#startedAt = performance.now();
        this.#meter = new Meter();
        this.#tick ??= setInterval(() => {
          this.#refresh();
        }, 1000); // a stall must show without a progress event
        break;
      case 'progress':
        this.#meter.push(performance.now(), e.sentBytes);
        this.#refresh(e.sentBytes, e.totalBytes);
        break;
      case 'done':
        this.elapsedSeconds = Math.max(1, Math.round((performance.now() - this.#startedAt) / 1000));
        this.#stop();
        break;
      case 'error':
      case 'cancel':
      case 'deny':
      case 'peerLeft':
      case 'peerCancelled':
      case 'reset':
        this.#deps.abort(); // a slot request still in flight must not outlive this send
        this.#stop();
        break;
    }
  }
  #stop(): void {
    clearInterval(this.#tick);
    this.#tick = undefined;
  }
  #refresh(sent = this.figures.doneBytes, total = this.figures.totalBytes): void {
    const m = this.#meter.read(performance.now(), total, this.reconnecting);
    this.#latch.push({
      // never 100 before `done` (figure and valuetext read the same value)
      percent: Math.min(99, percentOf(sent, total)),
      doneBytes: sent,
      totalBytes: total,
      ...m,
    });
  }
}
