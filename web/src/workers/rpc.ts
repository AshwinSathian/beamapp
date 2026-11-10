// Typed RPC between the main thread and the crypto worker (architecture.md 2, crypto.md 10: raw keys never leave
// the worker). Both sides are an RpcPeer: each can call the other's methods and emit events.
//
// Wire format (structured clone; ArrayBuffers are transferred, never copied):
//   {k:'req', id, m, p}                     id: positive integer, unique per sender, increasing
//   {k:'res', id, ok:true, v}
//   {k:'res', id, ok:false, err:{kind, code}}   kind: 'protocol' | 'handshake' | 'sink' | 'app' | 'other'
//   {k:'ev', e, p}
// Errors thrown by a handler are serialised by class (ProtocolError, HandshakeError, SinkError, AppError -> their
// code; anything else -> kind 'other', code 'unexpected', never the message) and re-thrown on the caller side as
// the same class with the same code ('other' -> AppError('unexpected')). A request for an unknown method answers
// kind 'protocol', code 'unknown_method'. Messages that do not
// match the wire format are ignored. A response for an unknown id is ignored.
import { HandshakeError, ProtocolError, SinkError } from '../engine/errors';
import { AppError, isErrorCode } from '../flows/errors';
import type { CtrlManifest, FileFailReason, SealedSigMessage } from '../engine/messages';

export interface RpcPort {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export type MethodMap = Record<string, { params: unknown; result: unknown }>;
export type EventMap = Record<string, unknown>;

export type RpcWire =
  | { k: 'req'; id: number; m: string; p: unknown }
  | { k: 'res'; id: number; ok: true; v: unknown }
  | {
      k: 'res';
      id: number;
      ok: false;
      err: { kind: 'protocol' | 'handshake' | 'sink' | 'app' | 'other'; code: string };
    }
  | { k: 'ev'; e: string; p: unknown };

export type Handlers<M extends MethodMap> = {
  [K in keyof M]: (p: M[K]['params']) => Promise<M[K]['result']>;
};

type ErrKind = 'protocol' | 'handshake' | 'sink' | 'app' | 'other';
const KINDS: readonly string[] = ['protocol', 'handshake', 'sink', 'app', 'other'];
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

/** Serialises by class, never the message (it may hold a file name or path). Also used for the worker `error` event. */
export function toWireError(e: unknown): { kind: ErrKind; code: string } {
  if (e instanceof ProtocolError) return { kind: 'protocol', code: e.code };
  if (e instanceof HandshakeError) return { kind: 'handshake', code: e.code };
  if (e instanceof SinkError) return { kind: 'sink', code: e.code };
  if (e instanceof AppError) return { kind: 'app', code: e.code };
  return { kind: 'other', code: 'unexpected' };
}

/** Rebuilds the same class. The wire is untrusted: an app code outside the catalog becomes 'unexpected'. */
export function fromWireError(err: { kind: string; code: string }): Error {
  switch (err.kind) {
    case 'protocol':
      return new ProtocolError(err.code);
    case 'handshake':
      return new HandshakeError(err.code);
    case 'sink':
      return new SinkError(err.code);
    case 'app':
      return new AppError(isErrorCode(err.code) ? err.code : 'unexpected');
    default:
      return new AppError('unexpected');
  }
}

export class RpcPeer<
  Local extends MethodMap,
  Remote extends MethodMap,
  LocalEv extends EventMap,
  RemoteEv extends EventMap,
> {
  readonly #port: RpcPort;
  readonly #handlers: Handlers<Local>;
  #nextId = 1;
  readonly #pending = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();
  readonly #listeners = new Map<string, ((p: never) => void)[]>();

  constructor(port: RpcPort, handlers: Handlers<Local>) {
    this.#port = port;
    this.#handlers = handlers;
    port.onmessage = (ev) => {
      this.#receive(ev.data);
    };
  }

  #receive(w: unknown): void {
    if (!isObj(w)) return;
    if (
      w.k === 'req' &&
      typeof w.id === 'number' &&
      Number.isSafeInteger(w.id) &&
      w.id > 0 &&
      typeof w.m === 'string'
    ) {
      void this.#serve(w.id, w.m, w.p);
    } else if (w.k === 'res' && typeof w.id === 'number') {
      const p = this.#pending.get(w.id);
      if (!p) return;
      if (w.ok === true) {
        this.#pending.delete(w.id);
        p.resolve(w.v as never);
      } else if (
        w.ok === false &&
        isObj(w.err) &&
        typeof w.err.kind === 'string' &&
        typeof w.err.code === 'string'
      ) {
        this.#pending.delete(w.id);
        p.reject(
          fromWireError(
            KINDS.includes(w.err.kind) ? { kind: w.err.kind, code: w.err.code } : { kind: 'other', code: '' },
          ),
        );
      }
    } else if (w.k === 'ev' && typeof w.e === 'string') {
      for (const cb of this.#listeners.get(w.e) ?? []) cb(w.p as never);
    }
  }

  async #serve(id: number, m: string, p: unknown): Promise<void> {
    try {
      if (!Object.hasOwn(this.#handlers, m)) throw new ProtocolError('unknown_method');
      const h = this.#handlers[m] as (p: unknown) => Promise<unknown>;
      this.#port.postMessage({ k: 'res', id, ok: true, v: await h(p) } satisfies RpcWire);
    } catch (e) {
      this.#port.postMessage({ k: 'res', id, ok: false, err: toWireError(e) } satisfies RpcWire);
    }
  }

  call<K extends keyof Remote & string>(
    m: K,
    p: Remote[K]['params'],
    transfer?: Transferable[],
  ): Promise<Remote[K]['result']> {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      try {
        this.#port.postMessage({ k: 'req', id, m, p } satisfies RpcWire, transfer);
      } catch (e) {
        this.#pending.delete(id);
        reject(e instanceof Error ? e : new AppError('unexpected'));
      }
    });
  }
  emit<E extends keyof LocalEv & string>(e: E, p: LocalEv[E], transfer?: Transferable[]): void {
    this.#port.postMessage({ k: 'ev', e, p } satisfies RpcWire, transfer);
  }
  on<E extends keyof RemoteEv & string>(e: E, cb: (p: RemoteEv[E]) => void): void {
    const l = this.#listeners.get(e) ?? [];
    l.push(cb);
    this.#listeners.set(e, l);
  }
}

// ---------- the concrete main <-> crypto-worker contract ----------

/** Methods the worker implements (main thread calls them). Strings are b64u where they carry bytes. */
export type WorkerMethods = {
  /** Generate the ephemeral key pair. kLink and slotId are raw 16-byte values. */
  init: {
    params: { role: 's' | 'r'; kLink: Uint8Array; slotId: Uint8Array; proto: number; build: string };
    result: { hello: string };
  };
  /** The peer's plain `d` (hello). Derives keys; returns our plain confirm `d`. */
  peerHello: { params: { d: string }; result: { confirm: string } };
  /** The peer's plain confirm `d`. Throws HandshakeError('confirm_failed') on mismatch. Returns the 5 emoji. */
  peerConfirm: { params: { d: string }; result: { sas: string[] } };
  sealSig: { params: { msg: SealedSigMessage }; result: { d: string } };
  /** Enforces SeqGuard before opening (signalling.ts). */
  openSig: { params: { d: string }; result: { msg: SealedSigMessage } };
  /** Sender: the files to send. Files are structured-cloned (no copy of contents). */
  startSender: { params: { files: File[]; paths: string[]; dirs: string[]; text?: string }; result: null };
  startReceiver: { params: null; result: null };
  /** A (new) data channel opened; the engine attaches to it (engine.md 6). */
  channelOpened: { params: null; result: null };
  accept: { params: { verify: boolean }; result: null };
  decline: { params: null; result: null };
  cancel: { params: null; result: null };
};

/** Events the main thread emits to the worker (data-channel plumbing, fire and forget). */
export type MainEvents = {
  frameIn: { frame: ArrayBuffer };
  buffered: { bytes: number };
  drain: null;
  channelClosed: null;
};

/** Methods the main thread implements (worker calls them): the receiver's sinks run on the main thread. */
export type MainMethods = {
  sinkOpen: { params: { fileIdx: number; segments: string[]; size: number; mtime?: number }; result: null };
  sinkWrite: { params: { fileIdx: number; offset: number; data: ArrayBuffer }; result: null };
  sinkClose: { params: { fileIdx: number }; result: null };
  sinkAbort: { params: { fileIdx: number }; result: null };
};

/** Events the worker emits to the main thread. */
export type WorkerEvents = {
  frameOut: { frame: ArrayBuffer };
  /** Sender: sent/acked; receiver: written. */
  progress: { doneBytes: number; ackedBytes: number; totalBytes: number };
  manifest: { pages: CtrlManifest[] };
  text: { body: string };
  fileDone: { fileIdx: number };
  fileFailed: { fileIdx: number; reason: FileFailReason };
  done: { digests?: { fileIdx: number; blake3: string }[] };
  error: { kind: 'protocol' | 'handshake' | 'sink' | 'app' | 'other'; code: string };
};
