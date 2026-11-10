// End-to-end engine runner over the loopback harness. Used by sender/receiver unit tests and property tests.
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
import { vectorKeySchedule } from './vectors';

export interface TransferSetup {
  files: Uint8Array[];
  dirs?: string[];
  text?: string;
  sourceOpts?: (MemorySourceOptions | undefined)[];
  sinkOpts?: MemorySinkOptions;
  /** Fault plan per connection attempt; attempt k uses plans[k] (default: no faults). */
  plans?: FaultPlan[];
  verify?: boolean;
  /** Default 'accept'. */
  respond?: 'accept' | 'decline' | 'none';
  maxReconnects?: number;
  timeoutMs?: number;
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
  /** Max of (DATA frames delivered to the receiver) - (chunks written to sinks) over the run. */
  maxBacklog: number;
  /** Epoch field of every DATA frame delivered to the receiver, in order. */
  deliveredEpochs: number[];
}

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
    openSink: async (f) => (sinks[f.i] = new MemoryFileSink(s.sinkOpts ?? {})),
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
        deliveredEpochs.push(Buffer.from(f.buffer, f.byteOffset, f.byteLength).readUInt32BE(8));
        maxBacklog = Math.max(maxBacklog, delivered - written());
        s.onData?.(delivered, sender, receiver);
      }
    });
    pair.a.onClose(() => {
      if (!(senderDone && receiverDone) && attempt < (s.maxReconnects ?? 3)) void connect(attempt + 1);
    });
    await Promise.all([sender.attach(pair.a), receiver.attach(pair.b)]);
  };

  await connect(0);
  await settle(
    () => [
      senderDone,
      receiverDone,
      written(),
      r.texts.length,
      r.senderErrors.length,
      r.receiverErrors.length,
      pairs.length,
    ],
    150,
    s.timeoutMs ?? 30_000,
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
