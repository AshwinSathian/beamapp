// ENG-TRANSFER round 4: oversize frames are rejected before the DATA/control split; closing attach keeps its key schedule.
import { describe, expect, it } from 'vitest';
import type { ProtocolError } from './errors';
import { openCtrl } from './aead';
import { P } from './params';
import { ReceiverEngine } from './receiver';
import { SenderEngine } from './sender';
import { FakeClock, MemoryFileSink, MemorySourceFile, channelPair, settle } from './testing/loopback';
import { otherKeySchedule, vectorKeySchedule } from './testing/vectors';

const big = (type: number) => {
  const f = new Uint8Array(P.frame.maxMessage + 1);
  f[1] = type;
  return f;
};

describe('frame size ceiling', () => {
  it.each([1, 2])('receiver rejects an oversize frame of type %i', async (type) => {
    const pair = channelPair();
    const errors: Error[] = [];
    const rx = new ReceiverEngine({
      ks: vectorKeySchedule(),
      clock: new FakeClock(),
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
    await rx.attach(pair.b);
    pair.a.send(big(type));
    await settle(() => [errors.length], 80);
    expect(errors.map((e) => (e as ProtocolError).code)).toEqual(['bad_message']);
  });

  it('sender rejects an oversize frame', async () => {
    const pair = channelPair();
    const errors: Error[] = [];
    const tx = new SenderEngine({
      ks: vectorKeySchedule(),
      clock: new FakeClock(),
      files: [new MemorySourceFile(0, new Uint8Array(1))],
      dirs: [],
      paths: ['a'],
      events: {
        onProgress() {},
        onFileFailed() {},
        onDone() {},
        onError: (e) => errors.push(e),
      },
    });
    await tx.attach(pair.a);
    pair.b.send(big(2));
    await settle(() => [errors.length], 80);
    expect(errors.map((e) => (e as ProtocolError).code)).toEqual(['bad_message']);
  });
});

describe('attach while closing', () => {
  it('applies the new key schedule to the repeated cancel', async () => {
    const ks2 = otherKeySchedule();
    const rx = new ReceiverEngine({
      ks: vectorKeySchedule(),
      clock: new FakeClock(),
      openSink: () => Promise.resolve(new MemoryFileSink()),
      events: {
        onManifest() {},
        onText() {},
        onProgress() {},
        onFileDone() {},
        onFileFailed() {},
        onDone() {},
        onError() {},
      },
    });
    rx.cancel();
    const pair = channelPair();
    const got: Promise<unknown>[] = [];
    let seq = 0n;
    pair.a.onFrame((f) => got.push(openCtrl(ks2.keys['ctrl/r2s'], 2, f, seq++)));
    await rx.attach(pair.b, ks2);
    await settle(() => [got.length], 80);
    // open first (the sender rejects anything before it, Q34), then the repeated cancel, both under the new keys
    expect(await got[0]).toMatchObject({ seq: 0n, msg: { type: 'open' } });
    expect(await got[1]).toMatchObject({ seq: 1n, msg: { type: 'cancel', reason: 'user' } });
  });
});
