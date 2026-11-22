// End-to-end engine runner over the loopback harness. Used by sender/receiver unit tests and property tests.
import { SinkError } from '../errors';
import { ReceiverEngine } from '../receiver';
import { SenderEngine } from '../sender';
import type { ManifestAssembler } from '../manifest';
import {
  FakeClock,
  MemoryFileSink,
  MemorySourceFile,
  channelPair,
  installNonceSpy,
  settle,
  type ChannelPair,
  type FaultPlan,
  type MemorySinkOptions,
  type MemorySourceOptions,
} from './loopback';
import { otherKeySchedule, vectorKeySchedule } from './vectors';

export interface TransferSetup {
  files: Uint8Array[];
  dirs?: string[];
  text?: string;
  sourceOpts?: (MemorySourceOptions | undefined)[];
  sinkOpts?: MemorySinkOptions;
  /** openSink rejects with SinkError('too_large_for_sink') for these fileIdx (engine.md 4). */
  refuseSinks?: number[];
  /** Fault plan per connection attempt; attempt k uses plans[k] (default: no faults). */
  plans?: FaultPlan[];
  verify?: boolean;
  /** Default 'accept'. */
  respond?: 'accept' | 'decline' | 'none';
  maxReconnects?: number;
  timeoutMs?: number;
  /**
   * Connection attempts (0-based) that follow a re-run handshake: both engines get attach(channel, newKs) with a
   * fresh key schedule (engine.md 6). Attempt 0 always uses the vector key schedule.
   */
  newKeysOnAttempt?: number[];
  /** Called after each DATA frame is delivered to the receiver (n = count so far, across connections). */
  onData?: (n: number, sender: SenderEngine, receiver: ReceiverEngine) => void;
}

export interface TransferResult {
  sources: MemorySourceFile[];
  sinks: MemoryFileSink[];
  pairs: ChannelPair[];
  sender: SenderEngine;
  receiver: ReceiverEngine;
  manifest?: ManifestAssembler;
  texts: string[];
  fileDone: number[];
  fileFailedSender: Map<number, string>;
  fileFailedReceiver: Map<number, string>;
  senderDone: boolean;
  receiverDone: boolean;
  digests?: { fileIdx: number; blake3: Uint8Array }[];
  senderErrors: Error[];
  receiverErrors: Error[];
  nonceReuse: string[];
  nonceUses: number;
  /**
   * Max number of distinct DATA frames delivered at or above the receiver's position and not yet written, over
   * the run. Resends below the position (dropped by rule 1) are not backlog.
   */
  maxBacklog: number;
  /** Epoch field of every DATA frame delivered to the receiver, in order. */
  deliveredEpochs: number[];
}

/** Scenarios that never complete (truncation, no response) end after this much real time with no progress. */
const STALL_MS = 1000;

export async function runTransfer(s: TransferSetup): Promise<TransferResult> {
  const spy = installNonceSpy();
  const clock = new FakeClock();
  const ticker = setInterval(() => clock.advance(50), 2);
  try {
    return await run(s, spy, clock);
  } finally {
    clearInterval(ticker);
    spy.uninstall();
  }
}

async function run(
  s: TransferSetup,
  spy: ReturnType<typeof installNonceSpy>,
  clock: FakeClock,
): Promise<TransferResult> {
  const ks = vectorKeySchedule();
  const sources = s.files.map((b, k) => new MemorySourceFile(k, b, s.sourceOpts?.[k] ?? {}));
  const sinks: MemoryFileSink[] = [];
  const r: Partial<TransferResult> &
    Pick<TransferResult, 'texts' | 'fileDone' | 'senderErrors' | 'receiverErrors'> = {
    texts: [],
    fileDone: [],
    senderErrors: [],
    receiverErrors: [],
  };
  const fileFailedSender = new Map<number, string>();
  const fileFailedReceiver = new Map<number, string>();
  let senderDone = false;
  let receiverDone = false;
  let delivered = 0;
  let maxBacklog = 0;
  const pending = new Set<string>();
  const below = (f: number, c: number) => {
    const p = receiver.position;
    return f < p.fileIdx || (f === p.fileIdx && c < p.next);
  };
  const deliveredEpochs: number[] = [];
  const written = () => sinks.reduce((a, k) => a + (k?.writes.length ?? 0), 0);

  const sender = new SenderEngine({
    ks,
    files: sources,
    dirs: s.dirs ?? [],
    paths: sources.map((_, k) => `dir/f${k}.bin`),
    ...(s.text !== undefined ? { text: s.text } : {}),
    clock,
    events: {
      onProgress() {},
      onFileFailed: (i, reason) => fileFailedSender.set(i, reason),
      onDone: () => (senderDone = true),
      onError: (e) => r.senderErrors.push(e),
    },
  });
  const receiver = new ReceiverEngine({
    ks,
    clock,
    openSink: async (f) => {
      if (s.refuseSinks?.includes(f.i)) throw new SinkError('too_large_for_sink');
      return (sinks[f.i] = new MemoryFileSink(s.sinkOpts ?? {}));
    },
    events: {
      onManifest: (m) => {
        r.manifest = m;
        if ((s.respond ?? 'accept') === 'accept') receiver.accept({ verify: s.verify ?? false });
        else if (s.respond === 'decline') receiver.decline();
      },
      onText: (t) => r.texts.push(t),
      onProgress() {},
      onFileDone: (i) => r.fileDone.push(i),
      onFileFailed: (i, reason) => fileFailedReceiver.set(i, reason),
      onDone: (d) => {
        receiverDone = true;
        if (d) r.digests = d;
      },
      onError: (e) => r.receiverErrors.push(e),
    },
  });

  const pairs: ChannelPair[] = [];
  const connect = async (attempt: number): Promise<void> => {
    const pair = channelPair(s.plans?.[attempt] ?? {});
    pairs.push(pair);
    pair.b.onFrame((f) => {
      if (f[1] === 1) {
        delivered++;
        const b = Buffer.from(f.buffer, f.byteOffset, f.byteLength);
        deliveredEpochs.push(b.readUInt32BE(8));
        const fi = b.readUInt32BE(4);
        const ci = Number(b.readBigUInt64BE(12));
        for (const k of pending) {
          const [pf, pc] = k.split(':').map(Number) as [number, number];
          if (below(pf, pc)) pending.delete(k);
        }
        if (!below(fi, ci)) pending.add(`${fi}:${ci}`);
        maxBacklog = Math.max(maxBacklog, pending.size);
        s.onData?.(delivered, sender, receiver);
      }
    });
    pair.a.onClose(() => {
      if (!(senderDone && receiverDone) && attempt < (s.maxReconnects ?? 3)) void connect(attempt + 1);
    });
    if (s.newKeysOnAttempt?.includes(attempt)) {
      const ks2 = otherKeySchedule();
      await Promise.all([sender.attach(pair.a, ks2), receiver.attach(pair.b, ks2)]);
    } else {
      await Promise.all([sender.attach(pair.a), receiver.attach(pair.b)]);
    }
  };

  await connect(0);
  await settle(
    () => [
      senderDone,
      receiverDone,
      written(),
      delivered,
      receiver.position,
      r.texts.length,
      r.senderErrors.length,
      r.receiverErrors.length,
      pairs.length,
    ],
    150,
    s.timeoutMs ?? 30_000,
    () => (senderDone && receiverDone) || r.senderErrors.length > 0 || r.receiverErrors.length > 0,
    STALL_MS,
  );
  return {
    ...(r as TransferResult),
    sources,
    sinks,
    pairs,
    sender,
    receiver,
    fileFailedSender,
    fileFailedReceiver,
    senderDone,
    receiverDone,
    nonceReuse: spy.violations,
    nonceUses: spy.uses,
    maxBacklog,
    deliveredEpochs,
  };
}
