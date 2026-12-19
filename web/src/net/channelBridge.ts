// Main-thread glue between the RTCDataChannel and the crypto worker (NET-PEER; obligations in workers/rpc.ts and
// docs/open-questions.md Q48 (14), Q51 (10)). Frames cross as transferred ArrayBuffers. Nothing here logs.
//   - frameOut is dropped from the moment the channel closes (and before the first one) until `channelOpened` has
//     resolved; `relayed` is emitted for every frameOut taken (sent or dropped), `buffered` after every send; `drain` on bufferedamountlow.
//   - the caller attaches a channel only AFTER `peerConfirm` resolved (the worker attaches the engine on whichever
//     of the two comes last, a closed channel is never attached).
//   - receiver: on `done` / `error` close the channel and send nothing more.
//   - sender: `done` does NOT close the channel (the sealed done frame follows the event and is re-sent after a
//     reconnect); keep relaying until the receiver closes the channel or SENDER_DONE_GRACE_MS passes, then call
//     `cancel` (ends the worker and wipes its keys, Q48(3)).
import type { Clock, FileSink } from '../engine/io';
import type { RpcPeer, MainEvents, MainMethods, WorkerEvents, WorkerMethods } from '../workers/rpc';

/** Named constant (Q62): how long a finished sender waits for the receiver to close before releasing the worker. */
export const SENDER_DONE_GRACE_MS = 30_000;

export type BridgeRpc = Pick<
  RpcPeer<MainMethods, WorkerMethods, MainEvents, WorkerEvents>,
  'call' | 'emit' | 'on'
>;

export interface ChannelBridgeOptions {
  role: 's' | 'r';
  rpc: BridgeRpc;
  clock?: Clock;
  graceMs?: number;
}

export class ChannelBridge {
  readonly #o: ChannelBridgeOptions;
  readonly #clock: Clock;
  #dc: RTCDataChannel | undefined;
  #ready = false;
  #ended = false;
  #senderDone = false;
  #timer: unknown;

  constructor(o: ChannelBridgeOptions) {
    this.#o = o;
    this.#clock = o.clock ?? {
      now: () => Date.now(),
      setTimeout: (cb, ms) => setTimeout(cb, ms),
      clearTimeout: (h) => {
        clearTimeout(h as ReturnType<typeof setTimeout>);
      },
    };
    o.rpc.on('frameOut', ({ frame }) => {
      this.#send(frame);
    });
    o.rpc.on('error', () => {
      this.#end();
    });
    o.rpc.on('done', () => {
      if (o.role === 'r') this.#end();
      else if (!this.#ended && !this.#senderDone) {
        this.#senderDone = true;
        this.#timer = this.#clock.setTimeout(() => {
          this.release();
        }, o.graceMs ?? SENDER_DONE_GRACE_MS);
      }
    });
  }

  /** Call with an OPEN channel, after peerConfirm resolved. Also used for a rebuilt channel. */
  async attach(dc: RTCDataChannel): Promise<void> {
    if (this.#ended) return;
    this.#dc = dc;
    this.#ready = false;
    dc.onmessage = (e: MessageEvent) => {
      if (this.#dc !== dc || this.#ended || !(e.data instanceof ArrayBuffer)) return;
      this.#o.rpc.emit('frameIn', { frame: e.data }, [e.data]);
    };
    dc.onbufferedamountlow = () => {
      if (this.#dc !== dc || this.#ended) return;
      this.#o.rpc.emit('buffered', { bytes: dc.bufferedAmount });
      this.#o.rpc.emit('drain', null);
    };
    dc.onclose = () => {
      if (this.#dc !== dc) return;
      this.#ready = false;
      if (this.#ended) return;
      this.#o.rpc.emit('channelClosed', null);
      if (this.#senderDone) this.release();
    };
    if (!this.#isOpen(dc)) return;
    await this.#o.rpc.call('channelOpened', null);
    if (this.#dc === dc && this.#isOpen(dc) && !this.#isEnded()) this.#ready = true;
  }

  /** Sender: the receiver left or the grace elapsed. Ends the worker via `cancel` and closes the channel. */
  release(): void {
    if (this.#ended) return;
    const wasDone = this.#senderDone;
    this.#end();
    if (wasDone) void this.#o.rpc.call('cancel', null).catch(() => undefined);
  }

  #isOpen(dc: RTCDataChannel): boolean {
    return dc.readyState === 'open';
  }
  #isEnded(): boolean {
    return this.#ended;
  }

  #end(): void {
    this.#ended = true;
    this.#ready = false;
    if (this.#timer !== undefined) this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#dc?.close();
  }

  #send(frame: ArrayBuffer): void {
    const dc = this.#dc;
    if (!dc || !this.#ready || this.#ended || dc.readyState !== 'open') {
      this.#relayed(frame); // stale or closed: dropped
      return;
    }
    try {
      dc.send(frame);
    } catch {
      // The engine counted this frame as sent; closing the channel triggers channelClosed and the resume
      // handshake, whereas swallowing it would leave a gap the receiver treats as fatal.
      this.#relayed(frame);
      dc.close();
      return;
    }
    this.#o.rpc.emit('buffered', { bytes: dc.bufferedAmount });
    this.#relayed(frame);
  }

  /**
   * Every frame taken off the worker queue is reported, sent or dropped, even after the bridge ended: the worker
   * counts it as buffered until then. After `buffered`, so the worker overcounts for a moment rather than under.
   */
  #relayed(frame: ArrayBuffer): void {
    this.#o.rpc.emit('relayed', { bytes: frame.byteLength });
  }
}

/**
 * Handlers for the sink calls the worker makes on the main thread. `data` is never touched after `write`
 * (Q51(10): its buffer is transferred and detached when the array spans the whole buffer).
 */
export function sinkHandlers(
  open: (p: { fileIdx: number; segments: string[]; size: number; mtime?: number }) => Promise<FileSink>,
): { [K in keyof MainMethods]: (p: MainMethods[K]['params']) => Promise<null> } {
  const sinks = new Map<number, FileSink>();
  const opening = new Set<number>();
  const get = (i: number): FileSink => {
    const s = sinks.get(i);
    if (!s) throw new Error('no sink');
    return s;
  };
  return {
    sinkOpen: async (p) => {
      // Reserve the index before awaiting the open: two concurrent opens for one index must not both pass. The
      // contract test (peerlink.harden) lets a closed or aborted index open again, so the reservation ends with the open.
      if (sinks.has(p.fileIdx) || opening.has(p.fileIdx)) throw new Error('duplicate sink');
      opening.add(p.fileIdx);
      try {
        sinks.set(p.fileIdx, await open(p));
      } finally {
        opening.delete(p.fileIdx);
      }
      return null;
    },
    sinkWrite: async ({ fileIdx, offset, data }) => {
      await get(fileIdx).write(offset, new Uint8Array(data));
      return null;
    },
    sinkClose: async ({ fileIdx }) => {
      const s = get(fileIdx);
      sinks.delete(fileIdx);
      await s.close();
      return null;
    },
    sinkAbort: async ({ fileIdx }) => {
      const s = get(fileIdx);
      sinks.delete(fileIdx);
      await s.abort();
      return null;
    },
  };
}
