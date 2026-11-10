// ENG-FRAMES hardening: encodeHeader validates its input (protocol.md 4).
import { describe, expect, it } from 'vitest';
import { FrameType, encodeHeader, type FrameHeader } from './frames';

const ok: FrameHeader = {
  type: FrameType.DATA,
  isFinal: false,
  fileIdx: 0,
  epoch: 0,
  chunkIdx: 0n,
  ctLen: 16,
};

describe('encodeHeader hardening', () => {
  it.each<[string, Partial<FrameHeader>]>([
    ['fileIdx negative', { fileIdx: -1 }],
    ['fileIdx > u32', { fileIdx: 2 ** 32 }],
    ['epoch fractional', { epoch: 1.5 }],
    ['chunkIdx negative', { chunkIdx: -1n }],
    ['chunkIdx >= 2^64', { chunkIdx: 2n ** 64n }],
    ['ctLen below tag', { ctLen: 15 }],
    ['ctLen above max', { ctLen: 65496 + 16 + 1 }],
    ['CTRL fileIdx', { type: FrameType.CTRL, fileIdx: 1 }],
    ['CTRL epoch', { type: FrameType.CTRL, epoch: 1 }],
    ['CTRL final', { type: FrameType.CTRL, isFinal: true }],
  ])('rejects %s', (_n, patch) => {
    expect(() => encodeHeader({ ...ok, ...patch })).toThrow(RangeError);
  });
  it('accepts the maxima', () => {
    expect(() =>
      encodeHeader({ ...ok, fileIdx: 0xffffffff, epoch: 0xffffffff, chunkIdx: 2n ** 64n - 1n, ctLen: 65512 }),
    ).not.toThrow();
  });
});
