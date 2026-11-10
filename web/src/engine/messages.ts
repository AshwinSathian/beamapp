// Message types for protocol.md sections 3 (signalling payloads) and 5 (control frames).
// Wire key order (relevant only to test vectors): "type" first, then fields in the protocol.md table order.

import { b64uDecode, utf8 } from './bytes';
import { ProtocolError } from './errors';
import { P } from './params';

// protocol.md 3: signalling field maxima and the sdpMLineIndex u16.
const BUILD_MAX_CHARS = 64;
const LABEL_MAX_CHARS = 80;
const U16_MAX = 0xffff;
// protocol.md 5: fileIdx, epoch and entry index are u32 on the wire.
const U32_MAX = 0xffffffff;

const bad = (what: string): never => {
  throw new ProtocolError('bad_message', what);
};
type Obj = Record<string, unknown>;
const obj = (v: unknown, what: string): Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : bad(what);
const int = (v: unknown, what: string, max = Number.MAX_SAFE_INTEGER, min = 0): number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max ? v : bad(what);
const str = (v: unknown, what: string, maxChars = Infinity): string =>
  typeof v === 'string' && v.length <= maxChars ? v : bad(what);
const oneOf = <T extends string>(v: unknown, set: readonly T[], what: string): T =>
  set.includes(v as T) ? (v as T) : bad(what);
/** b64u string that decodes to exactly n bytes. Returns the string as received. */
const b64n = (v: unknown, n: number, what: string): string => {
  const s = str(v, what);
  let len = -1;
  try {
    len = b64uDecode(s).length;
  } catch (e) {
    if (!(e instanceof ProtocolError)) throw e;
  }
  return len === n ? s : bad(what);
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

function entry(v: unknown): ManifestEntry {
  const e = obj(v, 'entry');
  const i = int(e.i, 'entry.i', U32_MAX);
  const path = str(e.path, 'entry.path');
  if (e.kind === 'dir') return { i, kind: 'dir', path };
  if (e.kind !== 'file') return bad('entry.kind');
  const out: ManifestFileEntry = {
    i,
    kind: 'file',
    // deriveFileKey does not check the id length, so it is enforced here.
    id: b64n(e.id, 16, 'entry.id'),
    path,
    size: int(e.size, 'entry.size', P.manifest.maxFileSize),
  };
  if (e.mtime !== undefined) out.mtime = int(e.mtime, 'entry.mtime');
  return out;
}

function fileFailReason(v: unknown): FileFailReason {
  return oneOf(v, FILE_FAIL_REASONS, 'reason');
}

/** ProtocolError('unknown_ctrl') for an unknown type; ProtocolError('bad_message') for a bad field or limit. */
export function parseCtrl(json: unknown): CtrlMessage {
  const m = obj(json, 'ctrl');
  switch (m.type) {
    case 'open':
      return {
        type: 'open',
        commit: b64n(m.commit, 32, 'commit'),
        proto: int(m.proto, 'proto'),
        build: str(m.build, 'build', BUILD_MAX_CHARS),
      };
    case 'manifest': {
      const page = int(m.page, 'page');
      const pages = int(m.pages, 'pages', Number.MAX_SAFE_INTEGER, 1);
      if (page >= pages || !Array.isArray(m.entries)) return bad('manifest');
      if (m.entries.length > P.manifest.pageMaxEntries) return bad('manifest'); // bounds the parse (bad_message per engine.md 4); ManifestAssembler enforces bad_manifest
      return { type: 'manifest', page, pages, entries: m.entries.map(entry) };
    }
    case 'accept':
      if (typeof m.verify !== 'boolean') return bad('verify');
      return {
        type: 'accept',
        window: int(m.window, 'window', P.transfer.windowChunks, 1),
        verify: m.verify,
      };
    case 'decline':
      return { type: 'decline' };
    case 'ack':
      return { type: 'ack', fileIdx: int(m.fileIdx, 'fileIdx', U32_MAX), next: int(m.next, 'next') };
    case 'resume':
      return { type: 'resume', epoch: int(m.epoch, 'epoch', U32_MAX) };
    case 'position':
      return { type: 'position', fileIdx: int(m.fileIdx, 'fileIdx', U32_MAX), next: int(m.next, 'next') };
    case 'fileFailed':
      return {
        type: 'fileFailed',
        fileIdx: int(m.fileIdx, 'fileIdx', U32_MAX),
        reason: fileFailReason(m.reason),
      };
    case 'text': {
      const body = str(m.body, 'body');
      return utf8(body).length <= P.transfer.textMaxBytes ? { type: 'text', body } : bad('body');
    }
    case 'cancel':
      return { type: 'cancel', reason: oneOf(m.reason, CANCEL_REASONS, 'reason') };
    case 'done': {
      if (m.digests === undefined) return { type: 'done' };
      if (!Array.isArray(m.digests)) return bad('digests');
      return {
        type: 'done',
        digests: m.digests.map((d) => {
          const o = obj(d, 'digest');
          return { fileIdx: int(o.fileIdx, 'fileIdx', U32_MAX), blake3: b64n(o.blake3, 32, 'blake3') };
        }),
      };
    }
    default:
      throw new ProtocolError('unknown_ctrl');
  }
}

function sdp(v: unknown): SdpInit {
  const o = obj(v, 'sdp');
  const type = oneOf(o.type, ['offer', 'answer', 'pranswer', 'rollback'] as const, 'sdp.type');
  return o.sdp === undefined ? { type } : { type, sdp: str(o.sdp, 'sdp.sdp') };
}

const nullableStr = (v: unknown, what: string) => (v === null ? null : str(v, what));

function ice(v: unknown): IceInit {
  const o = obj(v, 'candidate');
  const out: IceInit = {};
  if (o.candidate !== undefined) out.candidate = str(o.candidate, 'candidate');
  if (o.sdpMid !== undefined) out.sdpMid = nullableStr(o.sdpMid, 'sdpMid');
  if (o.sdpMLineIndex !== undefined)
    out.sdpMLineIndex = o.sdpMLineIndex === null ? null : int(o.sdpMLineIndex, 'sdpMLineIndex', U16_MAX);
  if (o.usernameFragment !== undefined) out.usernameFragment = nullableStr(o.usernameFragment, 'ufrag');
  return out;
}

/** ProtocolError('bad_message') for an unknown type, bad field or limit. */
export function parseSealedSig(json: unknown): SealedSigMessage {
  const m = obj(json, 'sig');
  switch (m.type) {
    case 'peerInfo':
      return { type: 'peerInfo', label: str(m.label, 'label', LABEL_MAX_CHARS) };
    case 'allow':
      return { type: 'allow' };
    case 'deny':
      return { type: 'deny' };
    case 'sdp':
      return { type: 'sdp', sdp: sdp(m.sdp) };
    case 'ice':
      return { type: 'ice', candidate: m.candidate === null ? null : ice(m.candidate) };
    case 'needRelay':
      return { type: 'needRelay' };
    case 'cancel':
      return { type: 'cancel', reason: str(m.reason, 'reason') };
    default:
      return bad('type');
  }
}
/** ProtocolError('bad_message') for an unknown type, bad field or limit. */
export function parsePlainSig(json: unknown): PlainSigMessage {
  const m = obj(json, 'sig');
  if (m.type === 'hello')
    return {
      type: 'hello',
      pk: b64n(m.pk, 65, 'pk'),
      proto: int(m.proto, 'proto'),
      build: str(m.build, 'build', BUILD_MAX_CHARS),
    };
  if (m.type === 'confirm') return { type: 'confirm', tag: b64n(m.tag, 32, 'tag') };
  return bad('type');
}
