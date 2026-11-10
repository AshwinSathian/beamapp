// ENG-FRAMES. Spec: protocol.md 4. Vectors: files.json, ctrl.json, negative.json (kind decode).
import { describe, expect, it } from 'vitest';
import { ProtocolError } from './errors';
import { FrameType, decodeFrame, encodeHeader, type FrameHeader } from './frames';
import { hex, toHex, vec } from './testing/vectors';

const fv = vec('files');
const cv = vec('ctrl');
const neg = vec('negative');

function parseHeaderHex(h: string): FrameHeader {
  const b = Buffer.from(h, 'hex');
  return {
    type: b[1] as FrameType,
    isFinal: (b[2]! & 1) === 1,
    fileIdx: b.readUInt32BE(4),
    epoch: b.readUInt32BE(8),
    chunkIdx: b.readBigUInt64BE(12),
    ctLen: b.readUInt32BE(20),
  };
}

describe('encodeHeader', () => {
  it('FrameType values', () => {
    expect(FrameType).toEqual({ DATA: 1, CTRL: 2 });
  });
  it('every data and ctrl header vector, plus the >4 GiB file', () => {
    const hdrs: string[] = [
      ...fv.files.flatMap((f: any) => f.chunks.map((c: any) => c.headerHex)),
      ...cv.cases.map((c: any) => c.headerHex),
      fv.largeFile.headerHex,
    ];
    expect(hdrs.length).toBeGreaterThan(20);
    for (const h of hdrs) expect(toHex(encodeHeader(parseHeaderHex(h)))).toBe(h);
  });
});

describe('decodeFrame', () => {
  it('returns header, headerBytes and ct for valid frames', () => {
    for (const f of fv.files) {
      for (const c of f.chunks.filter((c: any) => c.frameHex)) {
        const frame = hex(c.frameHex);
        const d = decodeFrame(frame);
        expect(d.header).toEqual(parseHeaderHex(c.headerHex));
        expect(toHex(d.headerBytes)).toBe(c.headerHex);
        expect(toHex(d.ct)).toBe(c.frameHex.slice(48));
      }
    }
    const ctrl = decodeFrame(hex(cv.cases[0].frameHex));
    expect(ctrl.header.type).toBe(FrameType.CTRL);
    expect(ctrl.header.chunkIdx).toBe(0n);
  });

  it('accepts a CTRL seq above 2^32', () => {
    const big = cv.cases.find((c: any) => BigInt(c.seq) > 2n ** 32n);
    expect(decodeFrame(hex(big.frameHex)).header.chunkIdx).toBe(BigInt(big.seq));
  });

  const decodeCases = neg.cases.filter((c: any) => c.kind === 'decode');
  it.each(decodeCases.map((c: any) => [c.name, c.code, c.frameHex]) as [string, string, string][])(
    '%s -> %s',
    (_n, code, fh) => {
      let err: unknown;
      try {
        decodeFrame(hex(fh as string));
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ProtocolError);
      expect((err as ProtocolError).code).toBe(code);
    },
  );
});
