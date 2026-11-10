import { ProtocolError } from './errors';
import { P } from './params';

const { headerLen: H, tagLen: TAG, chunkPlaintext } = P.frame;

export const FrameType = { DATA: 1, CTRL: 2 } as const;
export type FrameType = (typeof FrameType)[keyof typeof FrameType];

export interface FrameHeader {
  type: FrameType;
  isFinal: boolean;
  fileIdx: number;
  epoch: number;
  chunkIdx: bigint;
  ctLen: number;
}

/** 24 bytes, protocol.md 4. */
export function encodeHeader(h: FrameHeader): Uint8Array {
  const u32 = (n: number) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
  if (!u32(h.fileIdx) || !u32(h.epoch)) throw new RangeError('fileIdx/epoch must be u32');
  if (h.chunkIdx < 0n || h.chunkIdx > 0xffffffffffffffffn) throw new RangeError('chunkIdx must be u64');
  if (!u32(h.ctLen) || h.ctLen < TAG || h.ctLen > chunkPlaintext + TAG)
    throw new RangeError('ctLen out of range');
  if (h.type === FrameType.CTRL && (h.fileIdx !== 0 || h.epoch !== 0 || h.isFinal))
    throw new RangeError('CTRL header must have fileIdx 0, epoch 0, isFinal false');
  const out = new Uint8Array(H);
  const v = new DataView(out.buffer);
  v.setUint8(0, P.protocol.version);
  v.setUint8(1, h.type);
  v.setUint8(2, h.isFinal ? 1 : 0);
  v.setUint32(4, h.fileIdx);
  v.setUint32(8, h.epoch);
  v.setBigUint64(12, h.chunkIdx);
  v.setUint32(20, h.ctLen);
  return out;
}

/** Validates per protocol.md 4 in the listed order; throws ProtocolError with the listed code. */
export function decodeFrame(frame: Uint8Array): {
  header: FrameHeader;
  headerBytes: Uint8Array;
  ct: Uint8Array;
} {
  if (frame.byteLength < H + TAG) throw new ProtocolError('short_frame');
  const v = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  if (v.getUint8(0) !== P.protocol.version) throw new ProtocolError('bad_version');
  const type = v.getUint8(1);
  if (type !== FrameType.DATA && type !== FrameType.CTRL) throw new ProtocolError('bad_type');
  const flags = v.getUint8(2);
  if (v.getUint8(3) !== 0 || (flags & ~1) !== 0) throw new ProtocolError('bad_flags');
  const ctLen = v.getUint32(20);
  if (ctLen !== frame.byteLength - H) throw new ProtocolError('bad_length');
  if (ctLen > chunkPlaintext + TAG) throw new ProtocolError('too_large');
  const header: FrameHeader = {
    type,
    isFinal: flags === 1,
    fileIdx: v.getUint32(4),
    epoch: v.getUint32(8),
    chunkIdx: v.getBigUint64(12),
    ctLen,
  };
  if (type === FrameType.CTRL && (header.fileIdx !== 0 || header.epoch !== 0 || flags !== 0))
    throw new ProtocolError('bad_ctrl_header');
  return { header, headerBytes: frame.subarray(0, H), ct: frame.subarray(H) };
}
