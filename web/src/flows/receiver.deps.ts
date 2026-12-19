// The real `deps.run` for the receiver flow (frontend.md 3, SCR-RECEIVER). One `Run` per receive owns the crypto
// worker, the SignallingClient, the PeerLink, the ChannelBridge and the sink; the flow reducer stays pure.
//
// Security (security.md, crypto.md 10): K_link arrives from the Router (the fragment was stripped from the address
// bar before anything else ran), goes to worker `init` and is zero-filled at once. The receiver token stays in the
// Run (the reducer drops it at a terminal phase, Q45/Q46). Every signalling payload except hello/confirm is sealed by
// the worker. File names and paths are untrusted: they reach the screen only as text, and every sink gets the
// sanitised segments the engine allocated (ENG-NAMES); this file runs the same PathAllocator over the manifest so the
// review shows the names the sinks will use. Nothing in this file logs.
//
// Lifecycle notes (docs/open-questions.md Q36, Q45, Q48, Q51, Q61-Q64):
//   - the terminal `bye` effect is the teardown trigger (as in sender.deps.ts); `done` keeps the flow open for
//     read-back `verified` results, cancel and error stop events into the flow.
//   - pickDestination is the FIRST thing that runs for a Save click: the File System Access picker is called before
//     any await (sinks.md 2). Sinks that need no picker (service worker, zip, blob) are prepared there too, while the
//     click's activation is fresh.
//   - sink `write` handlers never touch `data` after the call (Q51(10)); sinkHandlers() guarantees it.
//   - onError may arrive before a sink abort finishes (Q36): teardown aborts whatever is still open.
import { decodeSig } from '../engine/aead';
import { b64uDecode } from '../engine/bytes';
import { SinkError } from '../engine/errors';
import type { FileSink } from '../engine/io';
import type { CtrlManifest, ManifestEntry, SealedSigMessage } from '../engine/messages';
import { PathAllocator, splitAndSanitize } from '../engine/names';
import { P } from '../engine/params';
import type { Api } from '../net/api';
import { ChannelBridge, sinkHandlers } from '../net/channelBridge';
import type { PeerLinkOptions } from '../net/peer';
import { closeToErrorCode, type SignallingOptions } from '../net/signalling';
import { reviving } from '../net/sigRevive';
import { BlobSink } from '../sinks/blob';
import type { OpfsFileSink, OpfsStaged } from '../sinks/opfs';
import {
  FsaDirTarget,
  FsaFileSink,
  mapFsError,
  type FsaDirectoryHandleLike,
  type FsaFileHandleLike,
} from '../sinks/fsa';
import { readBackMatches } from '../sinks/readback';
import { chooseSink, opfsFits, type SinkCapabilities, type SinkKind } from '../sinks/select';
import { ZipSink, loadClientZip, zipFilename } from '../sinks/zip';
import type { MainMethods } from '../workers/rpc';
import { fromWireError } from '../workers/rpc';
import { AppError, toErrorCode } from './errors';
import type { ReceiverEffect, ReceiverEvent, ManifestSummary } from './receiver';
import { restoreLink as restoreFragment } from '../app/router';
import type { HistoryLike } from '../app/router';
import type { ReceiverFlowDeps } from './receiver.svelte';
import type { PeerLike, SenderRpc as WorkerRpc, SigLike } from './sender.deps';

export type { PeerLike, SigLike };
export type ReceiverRpc = WorkerRpc;

/** One manifest entry as the review shows it: the sanitised name the sink will use (a raw name is never shown). */
export interface ReceiveEntry {
  i: number;
  kind: 'file' | 'dir';
  /** Last segment. */
  name: string;
  /** Parent folder path, when the entry is inside a folder. */
  dir?: string;
  size: number;
}

/** What the page needs from the choice of destination (the done screen's "Saved to {folder}", the notice). */
export interface Destination {
  kind: SinkKind;
  /** Folder name for File System Access directory saves. */
  folder?: string;
}

/** Browser primitives for sinks, injected so the flow is testable without a browser. */
export interface SinkEnv {
  pickSaveFile(suggestedName: string): Promise<FsaFileHandleLike>;
  pickDirectory(): Promise<FsaDirectoryHandleLike>;
  /** Service-worker stream (sinks.md 3) for one download. `size` only for single files. */
  openStream(filename: string, size?: number): Promise<FileSink>;
  download(blob: Blob, filename: string): void;
  /** OPFS staging sink (sinks.md 1b) for one file of `size` bytes. Present only where the capability can be on. */
  openOpfs?(size: number): Promise<OpfsFileSink>;
  /** navigator.storage.estimate(), for the pre-accept space check (sinks.md 1). */
  estimate?(): Promise<{ quota?: number; usage?: number }>;
  ios: boolean;
  now(): Date;
}

export interface ReceiverDepsEnv {
  api: Pick<Api, 'claim' | 'turn'>;
  origin: string;
  build: string;
  /** "{Browser} on {OS}" sent sealed as peerInfo. */
  label: string;
  slotId: string;
  /** A fresh copy of the link key (null when there is none); the caller zero-fills it. The session drops its own
   *  copy once the slot is claimed, so a claimed link's key is not kept anywhere on the main thread. */
  kLink(): Uint8Array | null;
  history: HistoryLike;
  newWorker(sinks: { [K in keyof MainMethods]: (p: MainMethods[K]['params']) => Promise<null> }): {
    rpc: ReceiverRpc;
    terminate(): void;
  };
  newSignalling(o: SignallingOptions): SigLike;
  newPeer(o: PeerLinkOptions): PeerLike;
  wakeLock: { acquire(): void; release(): void };
  caps(): Promise<SinkCapabilities>;
  sinks: SinkEnv;
  /** The user chose "Download as zip" instead of a folder (File System Access, several files). */
  zipInstead(): boolean;
  onManifest?(entries: ReceiveEntry[], text: boolean, caps: SinkCapabilities): void;
  onDestination?(d: Destination): void;
  /** The OPFS sink finished: the file waits for the user's Save click (sinks.md 1b). `name` is the sanitised name. */
  onStaged?(staged: OpfsStaged, name: string): void;
  /** Data channel closed mid-transfer and not yet back (the UI shows the reconnecting state). */
  onReconnecting?(on: boolean): void;
  lostMs?: number;
  teardownMs?: number;
}

type Dispatch = (e: ReceiverEvent) => void;
type Dest =
  | { kind: 'fsa-file'; handle: FsaFileHandleLike; used: boolean }
  | { kind: 'fsa-dir'; target: FsaDirTarget }
  | { kind: 'sw-stream'; out: FileSink; used: boolean }
  | { kind: 'sw-zip'; zip: ZipSink }
  | { kind: 'blob' }
  | { kind: 'opfs-file'; sink: OpfsFileSink | null; name: string; adopted: boolean };

/** Read through a function: TS would otherwise keep a `dead` narrowing from before an await. */
const isDead = (run: Run): boolean => run.dead;

/** Named constant (frontend.md explicit constants): fileDone events are handed to the flow in batches this often. */
export const FILE_DONE_BATCH_MS = 50;

class Run {
  kLink: Uint8Array | undefined;
  sig: SigLike | undefined;
  peer: PeerLike | undefined;
  bridge: ChannelBridge | undefined;
  out: Promise<void> = Promise.resolve(); // sealed signalling leaves in seal order (SeqGuard)
  inbox: Promise<void> = Promise.resolve(); // incoming signalling is handled in arrival order
  events: Promise<void> = Promise.resolve(); // worker events reach the flow in emission order
  sas: string[] | undefined;
  label: string | undefined;
  confirmed = false;
  denied = false;
  allowed = false;
  verify = false;
  completed = false; // the worker reported done and the sink finished
  finished = false; // terminal phase reached
  dead = false; // no more events into the flow
  peerPresent = true;
  chanEver = false;
  chanOpen = false;
  connected = false;
  dc: RTCDataChannel | undefined;
  path: 'direct' | 'relayed' | undefined;
  entries: ReceiveEntry[] = [];
  segments = new Map<number, string[]>(); // sanitised, deduplicated path per entry index
  summary: ManifestSummary | undefined;
  caps: Promise<SinkCapabilities> | undefined;
  dest: Dest | undefined;
  open = new Map<number, FileSink>(); // sinks the engine has open (teardown aborts leftovers)
  handles = new Map<number, FsaFileHandleLike>(); // saved files, for read-back
  lostTimer: ReturnType<typeof setTimeout> | undefined;
  teardownTimer: ReturnType<typeof setTimeout> | undefined;
  constructor(
    readonly slotId: string,
    readonly token: string,
  ) {}
  worker!: { rpc: ReceiverRpc; terminate(): void };
}

const lastOf = (a: readonly string[]): string => a[a.length - 1] ?? '_';

export class ReceiverDeps implements ReceiverFlowDeps {
  #run: Run | undefined;
  constructor(private readonly env: ReceiverDepsEnv) {}

  run(fx: ReceiverEffect, dispatch: Dispatch): unknown {
    const run = this.#run;
    switch (fx.type) {
      case 'restoreLink': {
        const k = this.env.kLink();
        if (k) {
          restoreFragment(this.env.history, this.env.slotId, k);
          k.fill(0);
        }
        return;
      }
      case 'claim':
        return this.#claim(dispatch);
      case 'connectSignalling':
        return run && this.#connect(run, dispatch);
      case 'pickDestination':
        // Synchronous up to the picker call: this is the Save click (sinks.md 2).
        return run && this.#pick(run, fx.sink, dispatch);
      case 'accept':
        if (run) run.verify = fx.verify;
        return run?.worker.rpc.call('accept', { verify: fx.verify });
      case 'declineTransfer':
        return run?.worker.rpc.call('decline', null);
      case 'cancelTransfer':
        return run?.worker.rpc.call('cancel', null).catch(() => undefined);
      case 'acquireWakeLock':
        this.env.wakeLock.acquire();
        return;
      case 'releaseWakeLock':
        this.env.wakeLock.release();
        return;
      case 'bye':
        if (run) this.#bye(run, fx.reason);
        return;
    }
  }

  async #claim(dispatch: Dispatch): Promise<void> {
    const kLink = this.env.kLink();
    if (!kLink) throw new AppError('link_invalid');
    let claimed: { receiverToken: string };
    try {
      claimed = await this.env.api.claim(this.env.slotId);
    } catch (e) {
      kLink.fill(0);
      throw e;
    }
    const run = new Run(this.env.slotId, claimed.receiverToken);
    run.kLink = kLink;
    run.worker = this.env.newWorker(this.#sinks(run));
    this.#run = run;
    this.#wireWorker(run, dispatch);
    // Probing the service worker takes a moment: start it now, the manifest comes later.
    run.caps = this.env
      .caps()
      .catch(() => ({ fsa: false, swStream: false, inAppBrowser: false, ios: false }));
    dispatch({ type: 'claimed', receiverToken: claimed.receiverToken });
  }

  #wireWorker(run: Run, dispatch: Dispatch): void {
    const ev = (e: ReceiverEvent) => {
      if (!run.dead) dispatch(e);
    };
    // Worker events reach the flow in the order the worker emitted them: the manifest waits for the service-worker
    // probe (async), and a text, progress or done that arrived meanwhile must not overtake it.
    // fileDone comes once per file, and a reducer step per file copies the done list each time: quadratic over
    // 100k small files (audit N7). They go to the flow in batches every FILE_DONE_BATCH_MS instead, and every other
    // event flushes the batch first, so the order the flow sees is unchanged.
    let batch: number[] = [];
    let batchTimer: ReturnType<typeof setTimeout> | undefined;
    const flushDone = () => {
      clearTimeout(batchTimer);
      batchTimer = undefined;
      if (batch.length === 0) return;
      const fileIdxs = batch;
      batch = [];
      ev({ type: 'filesDone', fileIdxs });
    };
    const next = (f: () => void | Promise<void>, flush = true) => {
      run.events = run.events
        .then(() => {
          if (flush) flushDone();
          return f();
        })
        .catch((e: unknown) => {
          ev({ type: 'error', code: toErrorCode(e) });
        });
    };
    const { rpc } = run.worker;
    rpc.on('manifest', (m) => {
      next(() => this.#onManifest(run, m.pages, ev));
    });
    rpc.on('text', (t) => {
      next(() => {
        ev({ type: 'text', body: t.body });
      });
    });
    rpc.on('progress', (p) => {
      next(() => {
        ev({ type: 'progress', writtenBytes: p.doneBytes, totalBytes: p.totalBytes });
      });
    });
    rpc.on('fileDone', (f) => {
      next(() => {
        batch.push(f.fileIdx);
        batchTimer ??= setTimeout(() => {
          next(() => undefined);
        }, FILE_DONE_BATCH_MS);
      }, false);
    });
    rpc.on('fileFailed', (f) => {
      next(() => {
        ev({ type: 'fileFailed', fileIdx: f.fileIdx, reason: f.reason });
      });
    });
    rpc.on('done', (d) => {
      next(() => this.#onDone(run, d.digests, dispatch));
    });
    rpc.on('error', (e) => {
      next(() => {
        ev({ type: 'error', code: toErrorCode(fromWireError(e)) });
      });
    });
  }

  // ---- signalling ----

  async #connect(run: Run, dispatch: Dispatch): Promise<void> {
    const { rpc } = run.worker;
    const kLink = run.kLink as Uint8Array;
    let hello: string;
    try {
      ({ hello } = await rpc.call('init', {
        role: 'r',
        kLink,
        slotId: b64uDecode(run.slotId),
        proto: P.protocol.version,
        build: this.env.build,
      }));
    } finally {
      kLink.fill(0); // also when init rejects
      run.kLink = undefined;
    }

    // A transfer outlasts the client's rejoin schedule: once a channel existed, revive signalling until the run
    // ends (audit N2); the loss timer and teardown bound it.
    const sig = reviving(
      () =>
        this.env.newSignalling({
          origin: this.env.origin,
          slotId: run.slotId,
          role: 'r',
          token: run.token,
          proto: P.protocol.version,
          build: this.env.build,
        }),
      () => run.chanEver && !run.dead,
    );
    run.sig = sig;
    const fail = (e: unknown) => {
      if (!run.dead) dispatch({ type: 'error', code: toErrorCode(e) });
    };
    sig.onMessage((d) => {
      run.inbox = run.inbox.then(() => this.#incoming(run, d, dispatch)).catch(fail);
    });
    sig.onPeer((present) => {
      run.peerPresent = present;
      this.#watchLoss(run, dispatch);
    });
    sig.onClosed((code, reason) => {
      // The server is not on the data path: a closed socket does not stop an open channel (architecture.md 4).
      if (run.dead || run.chanOpen) return;
      fail(new AppError(reason === 'replaced' ? 'unexpected' : closeToErrorCode(code, reason)));
    });
    run.peerPresent = (await sig.connect()).peerPresent;
    sig.send(hello); // plain hello, once, as soon as the socket joins (protocol.md 3.1)
  }

  async #incoming(run: Run, d: string, dispatch: Dispatch): Promise<void> {
    if (run.dead) return;
    const { rpc } = run.worker;
    const f = decodeSig(d);
    if (f.kind === 0) {
      if (f.msg.type === 'hello') {
        const { confirm } = await rpc.call('peerHello', { d });
        run.sig?.send(confirm);
      } else {
        const { sas } = await rpc.call('peerConfirm', { d });
        run.sas = sas;
        run.confirmed = true;
        void this.#seal(run, { type: 'peerInfo', label: this.env.label }, dispatch);
        this.#maybeInfo(run, dispatch);
      }
      return;
    }
    const { msg } = await rpc.call('openSig', { d });
    switch (msg.type) {
      case 'peerInfo':
        run.label = msg.label;
        this.#maybeInfo(run, dispatch);
        return;
      case 'allow':
        if (run.allowed || !run.confirmed) return;
        run.allowed = true;
        await this.#startPeer(run, dispatch);
        if (!isDead(run)) dispatch({ type: 'allowed' });
        return;
      case 'deny':
        run.denied = true;
        dispatch({ type: 'denied' });
        return;
      case 'cancel':
        dispatch({ type: 'peerCancelled' });
        return;
      case 'sdp':
      case 'ice':
      case 'needRelay':
        await run.peer?.handleSignal(msg);
        return;
      default:
        return;
    }
  }

  #maybeInfo(run: Run, dispatch: Dispatch): void {
    if (run.sas && run.label !== undefined && !run.dead) {
      dispatch({ type: 'peerInfo', label: run.label, sas: run.sas });
    }
  }

  #seal(run: Run, msg: SealedSigMessage, dispatch: Dispatch): Promise<void> {
    const p = run.out.then(async () => {
      const { d } = await run.worker.rpc.call('sealSig', { msg });
      run.sig?.send(d);
    });
    run.out = p.catch((e: unknown) => {
      if (!run.dead) dispatch({ type: 'error', code: toErrorCode(e) });
    });
    return run.out;
  }

  // ---- peer connection ----

  async #startPeer(run: Run, dispatch: Dispatch): Promise<void> {
    // The engine must exist before the channel opens (the first frame is the sender's open).
    await run.worker.rpc.call('startReceiver', null);
    const peer = this.env.newPeer({
      role: 'r',
      sendSignal: (msg) => {
        void this.#seal(run, msg, dispatch);
      },
      fetchTurn: async () =>
        (await this.env.api.turn({ slotId: run.slotId, role: 'r', token: run.token })).iceServers,
    });
    run.peer = peer;
    run.bridge = new ChannelBridge({ role: 'r', rpc: run.worker.rpc });
    peer.onError((e) => {
      if (!run.dead) dispatch({ type: 'error', code: toErrorCode(e) });
    });
    peer.onPath((p) => {
      run.path = p;
      if (run.connected && !run.dead) dispatch({ type: 'path', path: p });
    });
    peer.onRebuilt((dc) => {
      void this.#attach(run, dc, dispatch);
    });
    void peer.channel.then((dc) => this.#attach(run, dc, dispatch)).catch(() => undefined); // already reported through onError
    await peer.start();
  }

  async #attach(run: Run, dc: RTCDataChannel, dispatch: Dispatch): Promise<void> {
    if (run.dead) return;
    run.dc = dc;
    dc.addEventListener('close', () => {
      if (run.dc !== dc) return;
      run.chanOpen = false;
      if (!run.finished && !run.dead) this.#watchLoss(run, dispatch);
    });
    await run.bridge?.attach(dc);
    if (isDead(run)) return;
    run.chanEver = true;
    run.chanOpen = true;
    this.#watchLoss(run, dispatch);
    if (!run.connected) {
      run.connected = true;
      run.sig?.markActive();
      dispatch({ type: 'connected', path: run.path ?? 'direct' });
    }
  }

  /** Lost = no data channel (after one existed) or no signalling peer (before any). Longer than the resume window = peer_left. */
  #watchLoss(run: Run, dispatch: Dispatch): void {
    if (run.dead || run.finished) return;
    const lost = run.chanEver ? !run.chanOpen : !run.peerPresent;
    this.env.onReconnecting?.(run.chanEver && !run.chanOpen);
    if (!lost) {
      clearTimeout(run.lostTimer);
      run.lostTimer = undefined;
      return;
    }
    run.lostTimer ??= setTimeout(() => {
      if (!run.dead) dispatch({ type: 'peerLeft' });
    }, this.env.lostMs ?? P.signalling.resumeTokenTtlMs);
  }

  // ---- manifest and sinks ----

  async #onManifest(run: Run, pages: CtrlManifest[], ev: Dispatch): Promise<void> {
    const entries: ManifestEntry[] = pages.flatMap((p) => p.entries);
    const alloc = new PathAllocator();
    const rows: ReceiveEntry[] = [];
    let total = 0;
    let max = 0;
    let files = 0;
    let dirs = 0;
    let nested = false;
    for (const e of entries) {
      let seg: string[];
      try {
        seg = alloc.allocate(splitAndSanitize(e.path), e.kind);
      } catch {
        seg = ['_']; // the engine fails this file; the raw path is never shown
      }
      run.segments.set(e.i, seg);
      const size = e.kind === 'file' ? e.size : 0;
      const row: ReceiveEntry = { i: e.i, kind: e.kind, name: lastOf(seg), size };
      if (seg.length > 1) row.dir = seg.slice(0, -1).join('/');
      rows.push(row);
      if (e.kind === 'file') {
        files++;
        total += size;
        max = Math.max(max, size);
        if (seg.length > 1) nested = true;
      } else dirs++;
    }
    run.entries = rows;
    const textOnly = files === 0 && dirs === 0;
    let caps = await (run.caps ?? this.env.caps());
    if (isDead(run)) return;
    // sinks.md 1: free quota must cover the file plus the reserve, else the choice falls through (to sw-stream).
    if (caps.opfs === true && files === 1 && max >= P.sink.opfsMinBytes) {
      const est = await this.env.sinks.estimate?.().catch(() => undefined);
      if (isDead(run)) return;
      if (!opfsFits(est, max)) {
        const { opfs: _unused, ...rest } = caps; // absent, not false (select.ts)
        caps = rest;
      }
    }
    // A note needs no saving, so it never meets the sink rules.
    const sink = textOnly
      ? { kind: 'blob' as const }
      : chooseSink(caps, {
          fileCount: files,
          hasDirs: dirs > 0 || nested,
          totalBytes: total,
          maxFileBytes: max,
        });
    run.summary = { fileCount: files, dirCount: dirs, totalBytes: total, maxFileBytes: max, sink };
    // A zip may be chosen next: have its code in the page before the click (it is the only lazy chunk on the save path).
    if (sink.kind === 'sw-zip' || (sink.kind === 'fsa-dir' && caps.swStream))
      void loadClientZip().catch(() => undefined);
    this.env.onManifest?.(rows, textOnly, caps);
    ev({ type: 'manifest', summary: run.summary });
  }

  /** Runs inside the Save click: the picker call precedes every await. */
  #pick(run: Run, planned: SinkKind, dispatch: Dispatch): Promise<void> {
    const kind: SinkKind = planned === 'fsa-dir' && this.env.zipInstead() ? 'sw-zip' : planned;
    const files = run.entries.filter((e) => e.kind === 'file');
    const ready = (d: Destination) => {
      if (isDead(run)) return;
      this.env.onDestination?.(d);
      dispatch({ type: 'destinationReady' });
    };
    const cancelled = (e: unknown): void => {
      const name = typeof e === 'object' && e !== null ? (e as { name?: unknown }).name : undefined;
      if (name === 'AbortError') dispatch({ type: 'pickerCancelled' });
      else if (name === 'SecurityError' && kind === 'fsa-dir') dispatch({ type: 'folderBlocked' });
      else throw mapFsError(e);
    };
    switch (kind) {
      case 'fsa-file': {
        const picked = this.env.sinks.pickSaveFile(files[0]?.name ?? '_');
        return picked.then((handle) => {
          run.dest = { kind, handle, used: false };
          ready({ kind });
        }, cancelled);
      }
      case 'fsa-dir': {
        const picked = this.env.sinks.pickDirectory();
        return picked.then(async (dir) => {
          const target = new FsaDirTarget(dir);
          for (const d of run.entries.filter((e) => e.kind === 'dir')) {
            await target.ensureDir([...(d.dir ? d.dir.split('/') : []), d.name]);
          }
          run.dest = { kind, target };
          ready({ kind, folder: dir.name });
        }, cancelled);
      }
      case 'sw-stream':
        return this.env.sinks
          .openStream(files[0]?.name ?? '_', files[0]?.size)
          .then((out) => {
            run.dest = { kind, out, used: false };
            ready({ kind });
          })
          .catch((e: unknown) => {
            throw e instanceof SinkError ? e : new SinkError('write_failed');
          });
      case 'sw-zip':
        return (async () => {
          const out = await this.env.sinks.openStream(zipFilename(this.env.sinks.now()));
          const zip = ZipSink.create({ out, now: this.env.sinks.now() });
          for (const d of run.entries.filter((e) => e.kind === 'dir')) {
            zip.addDir([...(d.dir ? d.dir.split('/') : []), d.name]);
          }
          run.dest = { kind, zip };
          ready({ kind });
        })();
      case 'blob':
        run.dest = { kind };
        ready({ kind });
        return Promise.resolve();
      case 'opfs-file':
        // Nothing to pick: the staging file is created when the engine opens the first sink. The Save click only
        // starts the receive; the download click comes later, at the done screen (sinks.md 1b).
        run.dest = { kind, sink: null, name: files[0]?.name ?? '_', adopted: false };
        ready({ kind });
        return Promise.resolve();
      case 'refuse':
        return Promise.reject(new SinkError('too_large_for_browser'));
    }
  }

  #sinks(run: Run) {
    return sinkHandlers(async (p) => {
      const sink = await this.#openSink(run, p);
      // Track what is open so teardown can abort a leftover (Q36); the worker's own close/abort removes it.
      const tracked: FileSink = {
        write: (offset, data) => sink.write(offset, data),
        close: async () => {
          run.open.delete(p.fileIdx);
          await sink.close();
        },
        abort: async () => {
          run.open.delete(p.fileIdx);
          await sink.abort();
        },
      };
      run.open.set(p.fileIdx, tracked);
      return tracked;
    });
  }

  async #openSink(
    run: Run,
    p: { fileIdx: number; segments: string[]; size: number; mtime?: number },
  ): Promise<FileSink> {
    const d = run.dest;
    switch (d?.kind) {
      case 'fsa-file': {
        if (d.used) throw new SinkError('write_failed'); // createWritable would truncate the saved file
        d.used = true;
        const s = await FsaFileSink.open(d.handle, null);
        run.handles.set(p.fileIdx, s.file);
        return s;
      }
      case 'fsa-dir': {
        const s = await d.target.openFile(p.segments);
        run.handles.set(p.fileIdx, s.file);
        return s;
      }
      case 'sw-stream':
        if (d.used) throw new SinkError('write_failed');
        d.used = true;
        return d.out;
      case 'sw-zip':
        return d.zip.openEntry(p.segments, p.mtime);
      case 'opfs-file': {
        if (d.sink || !this.env.sinks.openOpfs) throw new SinkError('write_failed'); // one file only
        const sink = await this.env.sinks.openOpfs(p.size);
        if (run.dead || run.dest !== d) {
          // The run ended while the file was being created: teardown found no sink to clean up.
          await sink.abort();
          throw new SinkError('write_failed');
        }
        d.sink = sink;
        return sink;
      }
      case 'blob':
        return new BlobSink({
          filename: lastOf(p.segments),
          size: p.size,
          ios: this.env.sinks.ios,
          download: (blob, name) => {
            this.env.sinks.download(blob, name);
          },
        });
      default:
        throw new SinkError('write_failed'); // no destination was chosen: the engine never opens a sink before accept
    }
  }

  async #onDone(run: Run, digests: { fileIdx: number; blake3: string }[] | undefined, dispatch: Dispatch) {
    try {
      // sw-zip: the archive ends only when every entry is in; the stream closes when the browser has read it all.
      if (run.dest?.kind === 'sw-zip') await run.dest.zip.finish();
    } catch (e) {
      if (!run.dead) dispatch({ type: 'error', code: toErrorCode(e) });
      return;
    }
    run.completed = true;
    if (run.dead) return;
    if (run.dest?.kind === 'opfs-file' && run.dest.sink?.staged) {
      run.dest.adopted = true; // from here the session owns the file (Save file / Discard / cleanup)
      this.env.onStaged?.(run.dest.sink.staged, run.dest.name);
    }
    dispatch({ type: 'done' });
    // sinks.md 6: read-back after close; a result is only ever reported for a file that has a matching digest.
    if (!run.verify || !digests) return;
    void this.#readBack(run, digests, dispatch);
  }

  /** Not part of the event chain: a large file takes a while to re-read. */
  async #readBack(run: Run, digests: { fileIdx: number; blake3: string }[], dispatch: Dispatch) {
    for (const dg of digests) {
      const h = run.handles.get(dg.fileIdx);
      if (!h) continue;
      const ok = await readBackMatches(h, dg.blake3);
      dispatch({ type: 'verified', fileIdx: dg.fileIdx, ok });
    }
  }

  // ---- terminal ----

  #bye(run: Run, reason: 'done' | 'cancel' | 'error'): void {
    this.#run = undefined;
    run.finished = true;
    if (reason !== 'done') run.dead = true; // after done, read-back results may still reach the flow
    clearTimeout(run.lostTimer);
    this.env.onReconnecting?.(false);
    // Before the data channel exists the sender learns of a stop through a sealed cancel (protocol.md 3.2).
    if (reason !== 'done' && !run.chanEver && run.confirmed && !run.denied) {
      void this.#seal(run, { type: 'cancel', reason: 'user' }, () => undefined);
    }
    void run.out.then(() => run.sig?.bye(reason));
    // a moment for the cancel / decline frame to leave, then everything goes
    clearTimeout(run.teardownTimer);
    run.teardownTimer = setTimeout(() => {
      this.#teardown(run);
    }, this.env.teardownMs ?? 1000);
  }

  #teardown(run: Run): void {
    run.kLink?.fill(0); // a claim whose connect never ran
    run.kLink = undefined;
    run.bridge?.release();
    run.peer?.close();
    run.worker.rpc.close();
    run.worker.terminate();
    // Q36: the worker's abort may not have finished; make sure no half-written sink outlives the page's interest.
    for (const s of [...run.open.values()]) void s.abort().catch(() => undefined);
    run.open.clear();
    // A closed OPFS sink leaves run.open before the page adopts its file: remove it here if no session ever did,
    // else plaintext stays on disk with this tab's lock held (sinks.md 1b).
    const o = run.dest;
    if (o?.kind === 'opfs-file' && !o.adopted && o.sink) {
      void (o.sink.staged ? o.sink.staged.discard() : o.sink.abort()).catch(() => undefined);
    }
    if (!run.completed) {
      const d = run.dest;
      if (d?.kind === 'sw-stream' && !d.used) void d.out.abort().catch(() => undefined);
      if (d?.kind === 'sw-zip') void Promise.resolve(d.zip.abort()).catch(() => undefined);
    }
    run.dest = undefined;
  }
}
