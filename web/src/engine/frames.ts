const ni = (): never => {
  throw new Error('not implemented: ENG-FRAMES');
};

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
  return ni();
}
/** Validates per protocol.md 4 in the listed order; throws ProtocolError with the listed code. */
export function decodeFrame(frame: Uint8Array): {
  header: FrameHeader;
  headerBytes: Uint8Array;
  ct: Uint8Array;
} {
  return ni();
}
