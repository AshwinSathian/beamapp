// The real `deps.run` for the sender flow (frontend.md 3, SCR-SENDER). One `Run` per send owns the crypto worker,
// the SignallingClient, the PeerLink and the ChannelBridge; the flow reducer stays pure.
//
// Security (security.md, crypto.md 10): K_link is made here, handed to the worker `init` and zero-filled at once;
// it lives on the main thread only inside the share link (the URL fragment). The slot token stays in the Run.
// Every signalling payload except hello/confirm is sealed by the worker. Nothing in this file logs.
//
// Lifecycle notes (docs/open-questions.md Q45, Q48, Q61-Q64):
//   - the terminal `bye` effect is the teardown trigger: every resource is created after the slot exists, so every
//     terminal phase that has something to clean up carries `bye`. A finished sender keeps relaying until the
//     receiver closes the channel or SENDER_DONE_GRACE_MS (the bridge then calls worker `cancel`), and is torn
//     down one second after that.
//   - after `done` the Run is only `muted` (no events into the flow), not `dead`: the receiver may still need a
//     rebuilt channel to get the sealed done frame (engine.md 6 rule 4, lossless parity), so sdp/ice and a rebuilt
//     channel are still served until the receiver is gone (channel closed AND signalling peer left) or
//     SENDER_DONE_GRACE_MS; only then does the worker end, signalling `bye('done')` leave and teardown run (Q67).
//   - signalling `onClosed` is ignored while a data channel is open (the server is not on the data path).
//   - the engine has no `accepted` event: the first progress/fileFailed/done after startTransfer means the
//     receiver accepted (a text-only send ends with `done` straight from `offering`).
import { decodeSig } from '../engine/aead';
import { b64uDecode, b64uEncode } from '../engine/bytes';
import type { SealedSigMessage } from '../engine/messages';
import { P } from '../engine/params';
import type { Api } from '../net/api';
import { ChannelBridge, SENDER_DONE_GRACE_MS } from '../net/channelBridge';
import type { PeerLink, PeerLinkOptions } from '../net/peer';
import { closeToErrorCode, type SignallingClient, type SignallingOptions } from '../net/signalling';
import { reviving } from '../net/sigRevive';
import type { MainMethods, RpcPeer, MainEvents, WorkerEvents, WorkerMethods } from '../workers/rpc';
import { fromWireError } from '../workers/rpc';
import { AppError, toErrorCode } from './errors';
import type { SenderEffect, SenderEvent } from './sender';
import type { SenderFlowDeps } from './sender.svelte';

export type SenderRpc = Pick<
  RpcPeer<MainMethods, WorkerMethods, MainEvents, WorkerEvents>,
  'call' | 'emit' | 'on' | 'close'
>;
export type SigLike = Pick<
  SignallingClient,
  'connect' | 'send' | 'onMessage' | 'onPeer' | 'onClosed' | 'markActive' | 'bye'
>;
export type PeerLike = Pick<
  PeerLink,
  'handleSignal' | 'start' | 'channel' | 'onPath' | 'onRebuilt' | 'onError' | 'close'
>;

export interface Selection {
  files: File[];
  paths: string[];
  dirs: string[];
  text?: string;
}

export interface SenderDepsEnv {
  api: Pick<Api, 'createSlot' | 'turn'>;
  origin: string;
  build: string;
  /** "{Browser} on {OS}" sent sealed as peerInfo. */
  label: string;
  webrtc: boolean;
  newWorker(): { rpc: SenderRpc; terminate(): void };
  newSignalling(o: SignallingOptions): SigLike;
  newPeer(o: PeerLinkOptions): PeerLike;
  wakeLock: { acquire(): void; release(): void };
  randomBytes(n: number): Uint8Array;
  selection(): Selection;
  /** Data channel closed mid-transfer and not yet back (the UI shows the reconnecting state). */
  onReconnecting?(on: boolean): void;
  graceMs?: number;
  lostMs?: number;
}

/** Read through a function: TS would otherwise keep the `dead` narrowing from before an await. */
const isDead = (run: Run): boolean => run.dead;

/** Everything one send owns. */
class Run {
  kLink: Uint8Array | undefined;
  sig: SigLike | undefined;
  peer: PeerLike | undefined;
  bridge: ChannelBridge | undefined;
  out: Promise<void> = Promise.resolve(); // sealed signalling is sent in seal order (SeqGuard needs increasing seq)
  inbox: Promise<void> = Promise.resolve(); // incoming signalling is handled in arrival order
  sas: string[] | undefined;
  label: string | undefined;
  confirmed = false;
  denied = false;
  started = false; // startTransfer ran
  hasFiles = false;
  dc: RTCDataChannel | undefined; // the newest channel; a late close of an older one is not a loss
  accepted = false;
  finished = false; // terminal phase reached
  muted = false; // no more events into the flow (set at every bye)
  dead = false; // no more work at all (cancel/error bye, or the end of the done grace)
  postDone = false; // done: relaying for a possible rebuilt channel until the receiver is gone
  bridgeSpent = false; // the bridge released after done (first channel close): a rebuilt channel needs a new one
  workerEnded = false;
  byeReason: 'done' | 'cancel' | 'error' = 'cancel';
  byeSent = false;
  graceTimer: ReturnType<typeof setTimeout> | undefined;
  peerPresent = true;
  peerEver = false; // a receiver has been present at least once
  chanEver = false;
  chanOpen = false;
  path: 'direct' | 'relayed' | undefined;
  connected = false;
  lostTimer: ReturnType<typeof setTimeout> | undefined;
  teardownTimer: ReturnType<typeof setTimeout> | undefined;
  constructor(
    readonly slotId: string,
    readonly token: string,
    readonly worker: { rpc: SenderRpc; terminate(): void },
  ) {}
}

export class SenderDeps implements SenderFlowDeps {
  #run: Run | undefined;
  /** The newest run, kept past its bye (done grace) so leave() can still reach it. */
  #last: Run | undefined;
  #gen = 0; // bumped at every terminal: a createSlot answer from an older generation is discarded
  constructor(private readonly env: SenderDepsEnv) {}

  /** The flow went terminal (or was reset) without a bye effect, e.g. sign-out while `creating`. */
  abort(): void {
    this.#gen++;
  }

  /**
   * The page is going away (pagehide): send bye now. #sigBye waits for queued sealed messages, and an unloading
   * page gives no time for that; the slot would hold one of the address's slot.perIpMax places until a TTL ends.
   * Also ends a run in its done grace. The flow's cancel, dispatched first, sets the reason.
   */
  leave(): void {
    const run = this.#last;
    if (!run?.sig || run.byeSent) return;
    run.byeSent = true;
    run.sig.bye(run.byeReason);
  }

  run(fx: SenderEffect, flowDispatch: (e: SenderEvent) => void): unknown {
    const run = this.#run;
    // A muted run (done) never reaches the flow again: a late event must not land in the next send.
    const dispatch = run
      ? (e: SenderEvent) => {
          if (!run.muted) flowDispatch(e);
        }
      : flowDispatch;
    switch (fx.type) {
      case 'createSlot':
        return this.#createSlot(flowDispatch);
      case 'connectSignalling':
        return run && this.#connect(run, dispatch);
      case 'sendAllow':
        if (run) void this.#seal(run, { type: 'allow' }, dispatch);
        return;
      case 'sendDeny':
        if (run) {
          run.denied = true;
          void this.#seal(run, { type: 'deny' }, dispatch);
        }
        return;
      case 'startPeer':
        return run && this.#startPeer(run, dispatch);
      case 'startTransfer':
        return run && this.#startTransfer(run);
      case 'cancelTransfer':
        return run?.worker.rpc.call('cancel', null).catch(() => undefined);
      case 'acquireWakeLock':
        this.env.wakeLock.acquire();
        return;
      case 'releaseWakeLock':
        this.env.wakeLock.release();
        return;
      case 'bye':
        this.#gen++;
        if (run) this.#bye(run, fx.reason);
        return;
    }
  }

  async #createSlot(dispatch: (e: SenderEvent) => void): Promise<void> {
    if (!this.env.webrtc) throw new AppError('webrtc_unavailable');
    const gen = ++this.#gen;
    const s = await this.env.api.createSlot();
    if (gen !== this.#gen) return; // the flow ended while the request was pending: no key, no worker, no event
    const kLink = this.env.randomBytes(16);
    const link = `${this.env.origin}/r/${s.slotId}#${b64uEncode(kLink)}`;
    const run = new Run(s.slotId, s.senderToken, this.env.newWorker());
    run.kLink = kLink;
    this.#run = this.#last = run;
    this.#wireWorker(run, (e) => {
      if (!run.muted) dispatch(e);
    });
    dispatch({
      type: 'slotCreated',
      slotId: s.slotId,
      senderToken: s.senderToken,
      link,
      expiresAt: Date.parse(s.expiresAt),
    });
  }

  #wireWorker(run: Run, dispatch: (e: SenderEvent) => void): void {
    const ev = (e: SenderEvent) => {
      if (!run.dead) dispatch(e);
    };
    const ensureAccepted = () => {
      if (run.started && !run.accepted) {
        run.accepted = true;
        ev({ type: 'accepted' });
      }
    };
    const { rpc } = run.worker;
    rpc.on('progress', (p) => {
      ensureAccepted();
      ev({ type: 'progress', sentBytes: p.doneBytes, ackedBytes: p.ackedBytes, totalBytes: p.totalBytes });
    });
    rpc.on('fileFailed', (p) => {
      ensureAccepted();
      ev({ type: 'fileFailed', fileIdx: p.fileIdx, reason: p.reason });
    });
    rpc.on('done', () => {
      // Text-only: offering -> done directly (the reducer accepts it only with no files).
      if (run.hasFiles) ensureAccepted();
      ev({ type: 'done' });
    });
    rpc.on('error', (e) => {
      ev({ type: 'error', code: toErrorCode(fromWireError(e)) });
    });
  }

  async #connect(run: Run, dispatch: (e: SenderEvent) => void): Promise<void> {
    const { rpc } = run.worker;
    const kLink = run.kLink as Uint8Array;
    const { hello } = await rpc.call('init', {
      role: 's',
      kLink,
      slotId: b64uDecode(run.slotId),
      proto: P.protocol.version,
      build: this.env.build,
    });
    kLink.fill(0);
    run.kLink = undefined;
    if (isDead(run)) return; // stopped while init was pending: never join, never send HELLO

    // A transfer outlasts the client's rejoin schedule: once a channel existed, revive signalling until the run
    // ends (audit N2); the loss timer and teardown bound it.
    const sig = reviving(
      () =>
        this.env.newSignalling({
          origin: this.env.origin,
          slotId: run.slotId,
          role: 's',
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
      run.peerEver ||= present;
      if (present && !run.dead) dispatch({ type: 'peerJoined' });
      this.#watchLoss(run, dispatch);
      this.#maybeFinish(run);
    });
    sig.onClosed((code, reason) => {
      // The server is not on the data path: a closed socket does not stop an open channel (architecture.md 4).
      if (run.dead || run.chanOpen) return;
      fail(new AppError(reason === 'replaced' ? 'unexpected' : closeToErrorCode(code, reason)));
    });
    const { peerPresent } = await sig.connect();
    sig.send(hello); // plain hello, once, as soon as the socket joins (protocol.md 3.1)
    run.peerPresent = peerPresent;
    run.peerEver ||= peerPresent;
    if (peerPresent) dispatch({ type: 'peerJoined' });
  }

  /** Handles one incoming signalling payload. A throw becomes the flow's `error` (see caller). */
  async #incoming(run: Run, d: string, dispatch: (e: SenderEvent) => void): Promise<void> {
    if (run.dead) return;
    const { rpc } = run.worker;
    const f = decodeSig(d);
    if (f.kind === 0) {
      if (f.msg.type === 'hello') {
        const { confirm } = await rpc.call('peerHello', { d });
        run.sig?.send(confirm);
        dispatch({ type: 'peerJoined' });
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
      case 'cancel':
        dispatch({ type: 'peerCancelled' });
        return;
      case 'sdp':
      case 'ice':
      case 'needRelay':
        await run.peer?.handleSignal(msg);
        return;
      default:
        return; // allow/deny are sender-to-receiver only
    }
  }

  #maybeInfo(run: Run, dispatch: (e: SenderEvent) => void): void {
    if (run.sas && run.label !== undefined) dispatch({ type: 'peerInfo', label: run.label, sas: run.sas });
  }

  /** Queue a sealed message; order is seal order. */
  #seal(run: Run, msg: SealedSigMessage, dispatch: (e: SenderEvent) => void): Promise<void> {
    const p = run.out.then(async () => {
      const { d } = await run.worker.rpc.call('sealSig', { msg });
      run.sig?.send(d);
    });
    run.out = p.catch((e: unknown) => {
      if (!run.dead) dispatch({ type: 'error', code: toErrorCode(e) });
    });
    return run.out;
  }

  async #startPeer(run: Run, dispatch: (e: SenderEvent) => void): Promise<void> {
    const peer = this.env.newPeer({
      role: 's',
      sendSignal: (msg) => {
        void this.#seal(run, msg, dispatch);
      },
      fetchTurn: async () =>
        (await this.env.api.turn({ slotId: run.slotId, role: 's', token: run.token })).iceServers,
    });
    run.peer = peer;
    run.bridge = this.#newBridge(run);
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
    void peer.channel.then((dc) => this.#attach(run, dc, dispatch)).catch(() => undefined); // a rejected channel (close) was already reported through onError
    await peer.start();
  }

  #newBridge(run: Run): ChannelBridge {
    const { rpc } = run.worker;
    // After done the bridge's own `cancel` (first channel close) is held back: it cannot tell a dropped channel from
    // the receiver closing, and the worker must stay alive to re-send done on a rebuilt channel. #finishDone ends it.
    const held: SenderRpc = {
      emit: rpc.emit.bind(rpc), // RpcPeer is a class: its methods are not own properties, so no spread
      on: rpc.on.bind(rpc),
      close: rpc.close.bind(rpc),
      call: ((m: string, p: unknown) =>
        m === 'cancel' && run.postDone && !run.workerEnded
          ? Promise.resolve(null)
          : (rpc.call as (m: string, p: unknown) => Promise<unknown>)(m, p)) as SenderRpc['call'],
    };
    return new ChannelBridge({ role: 's', rpc: held, graceMs: this.env.graceMs ?? SENDER_DONE_GRACE_MS });
  }

  async #attach(run: Run, dc: RTCDataChannel, dispatch: (e: SenderEvent) => void): Promise<void> {
    if (run.dead) return;
    run.dc = dc;
    dc.addEventListener('close', () => {
      if (run.dc !== dc) return;
      run.chanOpen = false;
      if (run.postDone) {
        run.bridgeSpent = true;
        this.#maybeFinish(run);
      } else if (!run.dead) this.#watchLoss(run, dispatch);
    });
    if (run.bridgeSpent) {
      run.bridge = this.#newBridge(run);
      run.bridgeSpent = false;
    }
    await run.bridge?.attach(dc);
    if (isDead(run)) return; // torn down while the channel was attaching
    run.chanEver = true;
    run.chanOpen = true;
    this.#watchLoss(run, dispatch);
    if (!run.connected) {
      run.connected = true;
      run.sig?.markActive();
      dispatch({ type: 'connected', path: run.path ?? 'direct' });
    }
  }

  /**
   * Lost = no data channel (after one existed) or no signalling peer (before any channel). A loss that lasts longer
   * than the resume window is `peer_left`; a recovery cancels it (screens.md send-reconnecting).
   */
  #watchLoss(run: Run, dispatch: (e: SenderEvent) => void): void {
    if (run.dead || run.finished) return;
    // Waiting for a receiver that never came is not a loss (audit N6): the slot's own expiry bounds that wait.
    const lost = run.chanEver ? !run.chanOpen : run.peerEver && !run.peerPresent;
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

  async #startTransfer(run: Run): Promise<void> {
    const sel = this.env.selection();
    run.started = true;
    run.hasFiles = sel.files.length > 0;
    await run.worker.rpc.call('startSender', {
      files: sel.files,
      paths: sel.paths,
      dirs: sel.dirs,
      ...(sel.text !== undefined && { text: sel.text }),
    });
  }

  #bye(run: Run, reason: 'done' | 'cancel' | 'error'): void {
    this.#run = undefined;
    run.muted = true; // no more events into the flow; relaying and teardown carry on
    run.finished = true;
    run.byeReason = reason;
    clearTimeout(run.lostTimer);
    this.env.onReconnecting?.(false);
    if (reason === 'done') {
      // Keep the post-done reconnect path alive (see header); the end comes from #maybeFinish or the grace.
      run.postDone = true;
      run.graceTimer = setTimeout(() => {
        this.#finishDone(run);
      }, this.env.graceMs ?? SENDER_DONE_GRACE_MS);
      return;
    }
    run.dead = true;
    // Before the data channel exists the receiver learns of a stop through a sealed cancel (protocol.md 3.2).
    if (!run.chanEver && run.confirmed && !run.denied) {
      void this.#seal(run, { type: 'cancel', reason: 'user' }, () => undefined);
    }
    this.#sigBye(run);
    this.#scheduleTeardown(run, 1000); // a moment for the cancel frame to leave
  }

  /** Receiver gone = channel closed and the signalling peer left; a dropped channel keeps the peer present. */
  #maybeFinish(run: Run): void {
    if (run.postDone && !run.dead && !run.chanOpen && !run.peerPresent) this.#finishDone(run);
  }

  #finishDone(run: Run): void {
    if (run.dead) return;
    run.dead = true;
    clearTimeout(run.graceTimer);
    run.workerEnded = true;
    void run.worker.rpc.call('cancel', null).catch(() => undefined); // ends the worker and wipes its keys
    this.#sigBye(run);
    this.#scheduleTeardown(run, 1000);
  }

  /** Idempotent; after the queued sealed messages left. */
  #sigBye(run: Run): void {
    void run.out.then(() => {
      if (run.byeSent || !run.sig) return;
      run.byeSent = true;
      run.sig.bye(run.byeReason);
    });
  }

  #scheduleTeardown(run: Run, ms: number): void {
    clearTimeout(run.teardownTimer);
    run.teardownTimer = setTimeout(() => {
      run.sig?.bye(run.byeReason); // backstop (a join that raced a stop never stays open); bye is idempotent
      run.bridge?.release();
      run.peer?.close();
      run.worker.rpc.close();
      run.worker.terminate();
    }, ms);
  }
}
