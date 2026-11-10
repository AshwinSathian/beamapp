// Message types for protocol.md sections 3 (signalling payloads) and 5 (control frames).
// Wire key order (relevant only to test vectors): "type" first, then fields in the protocol.md table order.

const ni = (): never => {
  throw new Error('not implemented: ENG-MSG');
};

// ---------- signalling, plain (kind 0x00) ----------
export interface SigHello {
  type: 'hello';
  pk: string; // b64u, 65 bytes
  proto: number;
  build: string; // <= 64 chars
}
export interface SigConfirm {
  type: 'confirm';
  tag: string; // b64u, 32 bytes
}
export type PlainSigMessage = SigHello | SigConfirm;

// ---------- signalling, sealed (kind 0x01) ----------
/** Mirrors RTCSessionDescriptionInit without depending on DOM types. */
export interface SdpInit {
  type: 'offer' | 'answer' | 'pranswer' | 'rollback';
  sdp?: string;
}
/** Mirrors RTCIceCandidateInit without depending on DOM types. */
export interface IceInit {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}
export type SealedSigMessage =
  | { type: 'peerInfo'; label: string } // <= 80 chars
  | { type: 'allow' }
  | { type: 'deny' }
  | { type: 'sdp'; sdp: SdpInit }
  | { type: 'ice'; candidate: IceInit | null }
  | { type: 'needRelay' }
  | { type: 'cancel'; reason: string };

// ---------- manifest ----------
export interface ManifestFileEntry {
  i: number; // == fileIdx
  kind: 'file';
  id: string; // b64u, 16 bytes
  path: string;
  size: number; // 0..manifest.maxFileSize
  mtime?: number; // ms since epoch
}
export interface ManifestDirEntry {
  i: number;
  kind: 'dir';
  path: string;
}
export type ManifestEntry = ManifestFileEntry | ManifestDirEntry;

// ---------- control frames ----------
export const FILE_FAIL_REASONS = ['changed', 'unreadable', 'too_large_for_sink', 'write_failed'] as const;
export type FileFailReason = (typeof FILE_FAIL_REASONS)[number];
export const CANCEL_REASONS = ['user', 'error'] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

export interface CtrlOpen {
  type: 'open';
  commit: string; // b64u, 32 bytes
  proto: number;
  build: string;
}
export interface CtrlManifest {
  type: 'manifest';
  page: number; // >= 0
  pages: number; // >= 1
  entries: ManifestEntry[];
}
export interface CtrlAccept {
  type: 'accept';
  window: number; // == transfer.windowChunks
  verify: boolean; // ask the sender for BLAKE3 digests in done (sinks.md 6)
}
export interface CtrlDecline {
  type: 'decline';
}
export interface CtrlAck {
  type: 'ack';
  fileIdx: number;
  next: number;
}
export interface CtrlResume {
  type: 'resume';
  epoch: number;
}
export interface CtrlPosition {
  type: 'position';
  fileIdx: number;
  next: number;
}
export interface CtrlFileFailed {
  type: 'fileFailed';
  fileIdx: number;
  reason: FileFailReason;
}
export interface CtrlText {
  type: 'text';
  body: string; // <= transfer.textMaxBytes UTF-8 bytes
}
export interface CtrlCancel {
  type: 'cancel';
  reason: CancelReason;
}
export interface CtrlDone {
  type: 'done';
  digests?: { fileIdx: number; blake3: string }[]; // blake3: b64u, 32 bytes
}
export type CtrlMessage =
  | CtrlOpen
  | CtrlManifest
  | CtrlAccept
  | CtrlDecline
  | CtrlAck
  | CtrlResume
  | CtrlPosition
  | CtrlFileFailed
  | CtrlText
  | CtrlCancel
  | CtrlDone;

/** ProtocolError('unknown_ctrl') for an unknown type; ProtocolError('bad_message') for a bad field or limit. */
export function parseCtrl(json: unknown): CtrlMessage {
  return ni();
}
/** ProtocolError('bad_message') for an unknown type, bad field or limit. */
export function parseSealedSig(json: unknown): SealedSigMessage {
  return ni();
}
/** ProtocolError('bad_message') for an unknown type, bad field or limit. */
export function parsePlainSig(json: unknown): PlainSigMessage {
  return ni();
}
