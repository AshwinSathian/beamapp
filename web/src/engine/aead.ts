import type { FrameHeader } from './frames';
import type { CtrlMessage, PlainSigMessage, SealedSigMessage } from './messages';

const ni = (): never => {
  throw new Error('not implemented: ENG-AEAD');
};

export type DirTag = 1 | 2;

/** max(1, ceil(fileSize / frame.chunkPlaintext)). */
export function totalChunks(fileSize: number): number {
  return ni();
}
export function dataNonce(epoch: number, chunkIdx: bigint | number): Uint8Array {
  return ni();
}
export function seqNonce(dirTag: DirTag, seq: bigint): Uint8Array {
  return ni();
}
export function dataAad(
  headerBytes: Uint8Array,
  fileId: Uint8Array,
  totalChunks: number,
  fileSize: number,
): Uint8Array {
  return ni();
}

export interface DataSealInput {
  fileKey: Uint8Array;
  fileId: Uint8Array;
  fileIdx: number;
  epoch: number;
  chunkIdx: number;
  fileSize: number;
  plaintext: Uint8Array;
}
/** Returns the whole frame (header || ciphertext || tag). isFinal is set when chunkIdx == totalChunks - 1. */
export function sealData(i: DataSealInput): Promise<Uint8Array> {
  return ni();
}

export interface DataOpenInput {
  fileKey: Uint8Array;
  fileId: Uint8Array;
  fileSize: number;
  frame: Uint8Array;
}
/**
 * ProtocolError('auth_failed') on tag failure; ('bad_final') if isFinal != (chunkIdx == totalChunks-1);
 * ('bad_chunk') if chunkIdx >= totalChunks or the plaintext length is wrong for that index.
 */
export function openData(i: DataOpenInput): Promise<{ header: FrameHeader; plaintext: Uint8Array }> {
  return ni();
}

export function sealCtrl(
  key: Uint8Array,
  dirTag: DirTag,
  seq: bigint,
  msg: CtrlMessage,
): Promise<Uint8Array> {
  return ni();
}
/** ProtocolError('replay') if seq < minSeq. */
export function openCtrl(
  key: Uint8Array,
  dirTag: DirTag,
  frame: Uint8Array,
  minSeq: bigint,
): Promise<{ seq: bigint; msg: CtrlMessage }> {
  return ni();
}

export function encodePlainSig(msg: PlainSigMessage): string {
  return ni();
}
export function sealSig(
  key: Uint8Array,
  slotId: Uint8Array,
  dirTag: DirTag,
  seq: bigint,
  msg: SealedSigMessage,
): Promise<string> {
  return ni();
}
/** ProtocolError('bad_kind') for a kind byte other than 0x00 or 0x01. */
export function decodeSig(
  d: string,
): { kind: 0; msg: PlainSigMessage } | { kind: 1; seq: bigint; ct: Uint8Array } {
  return ni();
}
export function openSig(
  key: Uint8Array,
  slotId: Uint8Array,
  dirTag: DirTag,
  seq: bigint,
  ct: Uint8Array,
): Promise<SealedSigMessage> {
  return ni();
}
