// Q34: a cancel{user} lost with the channel is repeated after the reconnect as open + cancel, so the sender ends
// `cancelled` (crypto.md 8, engine.md 6 rule 2), not `failed` for a frame before `open`.
// Q35 (owner-delegated decision (b)): the flows never reattach after cancel() once the engine is over; a cancel
// lost after `over` is not repeated (the sender then ends by timeout). Documented here, not fixed.
import { describe, expect, it } from 'vitest';
import {
  MemoryFileSink,
  MemorySourceFile,
  FakeClock,
  channelPair,
  patternBytes,
  settle,
} from './testing/loopback';
import type { ProtocolError } from './errors';
import { ReceiverEngine } from './receiver';
import { SenderEngine } from './sender';
import { vectorKeySchedule } from './testing/vectors';

describe('cancel{user} lost with the channel', () => {
  it('is repeated as open + cancel after the reconnect and the sender ends cancelled', async () => {
    const ks = vectorKeySchedule();
    const clock = new FakeClock();
    const errors: Error[] = [];
    const tx = new SenderEngine({
      ks,
      files: [new MemorySourceFile(0, patternBytes(1000, 5), {})],
      dirs: [],
      paths: ['f.bin'],
      clock,
      events: { onProgress() {}, onFileFailed() {}, onDone() {}, onError: (e) => errors.push(e) },
    });
    const rx = new ReceiverEngine({
      ks,
      clock,
      openSink: () => Promise.resolve(new MemoryFileSink()),
      events: {
        onManifest() {},
        onText() {},
        onProgress() {},
        onFileDone() {},
        onFileFailed() {},
        onDone() {},
        onError: (e) => errors.push(e),
      },
    });
    const p1 = channelPair();
    await Promise.all([tx.attach(p1.a), rx.attach(p1.b)]);
    await settle(() => [tx.state, errors.length], 80);
    rx.cancel();
    p1.closeBoth(); // the cancel is sealed asynchronously: it dies with this channel
    const p2 = channelPair();
    await Promise.all([tx.attach(p2.a), rx.attach(p2.b)]);
    await settle(() => [tx.state, errors.length], 120);
    expect(errors.map((e) => (e as ProtocolError).code)).toEqual(['cancelled']); // the sender's own report
    expect(tx.state).toBe('cancelled');
  });
});
