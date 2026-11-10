// ENG-MSG. Spec: protocol.md 3 and 5. Validation rules tested here:
// - parseCtrl: unknown `type` -> ProtocolError('unknown_ctrl'); anything else wrong -> ProtocolError('bad_message').
// - parseSealedSig / parsePlainSig: anything wrong (including unknown type) -> ProtocolError('bad_message').
// - Integers must be safe non-negative integers. Strings must be strings. Extra fields are ignored.
// - Limits: build <= 64 chars, peerInfo.label <= 80 chars, text.body <= transfer.textMaxBytes UTF-8 bytes,
//   accept.window is an integer in 1..transfer.windowChunks, accept.verify is a boolean,
//   b64u fields decode to their stated byte length (pk 65, tag 32, commit 32, id 16, blake3 32),
//   enums: fileFailed.reason, cancel.reason (ctrl), sdp.type, manifest entry kind.
import { describe, expect, it } from 'vitest';
import { ProtocolError } from './errors';
import { parseCtrl, parsePlainSig, parseSealedSig } from './messages';
import { P } from './params';
import { vec } from './testing/vectors';

const cv = vec('ctrl');
const sv = vec('sig');

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ProtocolError);
    return (e as ProtocolError).code;
  }
  return undefined;
}

const b64 = (n: number) => Buffer.alloc(n, 1).toString('base64url');

describe('parseCtrl accepts every vector message unchanged', () => {
  it.each(cv.cases.map((c: any): string => c.plaintextJson) as string[])('%s', (json: string) => {
    const m = JSON.parse(json as string);
    expect(parseCtrl(m)).toEqual(m);
  });
});

describe('parseCtrl rejects', () => {
  const bad: [string, unknown, string][] = [
    ['not an object', 'open', 'bad_message'],
    ['null', null, 'bad_message'],
    ['unknown type', { type: 'teleport' }, 'unknown_ctrl'],
    ['open: short commit', { type: 'open', commit: b64(31), proto: 1, build: 'x' }, 'bad_message'],
    [
      'open: build too long',
      { type: 'open', commit: b64(32), proto: 1, build: 'x'.repeat(65) },
      'bad_message',
    ],
    ['accept: window 0', { type: 'accept', window: 0, verify: false }, 'bad_message'],
    [
      'accept: window above windowChunks',
      { type: 'accept', window: P.transfer.windowChunks + 1, verify: false },
      'bad_message',
    ],
    ['accept: verify missing', { type: 'accept', window: 256 }, 'bad_message'],
    ['accept: verify not boolean', { type: 'accept', window: 256, verify: 'yes' }, 'bad_message'],
    ['ack: negative next', { type: 'ack', fileIdx: 0, next: -1 }, 'bad_message'],
    ['ack: fractional fileIdx', { type: 'ack', fileIdx: 0.5, next: 0 }, 'bad_message'],
    ['ack: string next', { type: 'ack', fileIdx: 0, next: '1' }, 'bad_message'],
    ['resume: unsafe epoch', { type: 'resume', epoch: 2 ** 53 }, 'bad_message'],
    ['position: missing next', { type: 'position', fileIdx: 0 }, 'bad_message'],
    ['fileFailed: unknown reason', { type: 'fileFailed', fileIdx: 0, reason: 'cosmic_ray' }, 'bad_message'],
    ['text: too long', { type: 'text', body: 'é'.repeat(P.transfer.textMaxBytes / 2 + 1) }, 'bad_message'],
    ['cancel: unknown reason', { type: 'cancel', reason: 'bored' }, 'bad_message'],
    [
      'done: digest wrong length',
      { type: 'done', digests: [{ fileIdx: 0, blake3: b64(31) }] },
      'bad_message',
    ],
    ['done: digests not array', { type: 'done', digests: {} }, 'bad_message'],
    ['manifest: page >= pages', { type: 'manifest', page: 1, pages: 1, entries: [] }, 'bad_message'],
    ['manifest: pages 0', { type: 'manifest', page: 0, pages: 0, entries: [] }, 'bad_message'],
    [
      'manifest: bad kind',
      { type: 'manifest', page: 0, pages: 1, entries: [{ i: 0, kind: 'link', path: 'a' }] },
      'bad_message',
    ],
    [
      'manifest: id wrong length',
      {
        type: 'manifest',
        page: 0,
        pages: 1,
        entries: [{ i: 0, kind: 'file', id: b64(15), path: 'a', size: 1 }],
      },
      'bad_message',
    ],
    [
      'manifest: size above maxFileSize',
      {
        type: 'manifest',
        page: 0,
        pages: 1,
        entries: [{ i: 0, kind: 'file', id: b64(16), path: 'a', size: 2 ** 53 }],
      },
      'bad_message',
    ],
    [
      'manifest: path not string',
      { type: 'manifest', page: 0, pages: 1, entries: [{ i: 0, kind: 'dir', path: 5 }] },
      'bad_message',
    ],
  ];
  it.each(bad)('%s -> %s', (_n, msg, want) => {
    expect(codeOf(() => parseCtrl(msg))).toBe(want);
  });

  it('text at exactly textMaxBytes is accepted', () => {
    const body = 'a'.repeat(P.transfer.textMaxBytes);
    expect(parseCtrl({ type: 'text', body })).toEqual({ type: 'text', body });
  });
});

describe('signalling messages', () => {
  it.each(sv.sealed.map((s: any): string => s.json) as string[])(
    'parseSealedSig accepts %s',
    (json: string) => {
      const m = JSON.parse(json as string);
      expect(parseSealedSig(m)).toEqual(m);
    },
  );
  it.each(sv.plain.map((s: any): string => s.json) as string[])(
    'parsePlainSig accepts %s',
    (json: string) => {
      const m = JSON.parse(json as string);
      expect(parsePlainSig(m)).toEqual(m);
    },
  );
  const bad: [string, () => unknown][] = [
    ['sealed unknown type', () => parseSealedSig({ type: 'hello' })],
    ['peerInfo label too long', () => parseSealedSig({ type: 'peerInfo', label: 'x'.repeat(81) })],
    ['sdp bad type', () => parseSealedSig({ type: 'sdp', sdp: { type: 'banana', sdp: '' } })],
    ['ice candidate not object or null', () => parseSealedSig({ type: 'ice', candidate: 'x' })],
    ['plain unknown type', () => parsePlainSig({ type: 'allow' })],
    ['hello pk wrong length', () => parsePlainSig({ type: 'hello', pk: b64(64), proto: 1, build: 'x' })],
    ['confirm tag wrong length', () => parsePlainSig({ type: 'confirm', tag: b64(16) })],
    ['hello proto not integer', () => parsePlainSig({ type: 'hello', pk: b64(65), proto: '1', build: 'x' })],
  ];
  it.each(bad)('%s -> bad_message', (_n, fn) => {
    expect(codeOf(fn)).toBe('bad_message');
  });
});
