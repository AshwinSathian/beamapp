// ENG-AEAD. Spec: crypto.md 5-7, protocol.md 3-4. Vectors: files.json, ctrl.json, sig.json, negative.json.
import { describe, expect, it } from 'vitest';
import {
  dataAad,
  dataNonce,
  decodeSig,
  encodePlainSig,
  openCtrl,
  openData,
  openSig,
  sealCtrl,
  sealData,
  sealSig,
  seqNonce,
  totalChunks,
  type DirTag,
} from './aead';
import { ProtocolError } from './errors';
import { P } from './params';
import { hex, sha256Hex, toHex, vec, vectorPlaintext } from './testing/vectors';

const hs = vec('handshake');
const fv = vec('files');
const cv = vec('ctrl');
const sv = vec('sig');
const neg = vec('negative');

const ctrlKey = (dir: DirTag) => hex(hs.keys[dir === 1 ? 'ctrl/s2r' : 'ctrl/r2s']);
const sigKey = (dir: DirTag) => hex(hs.keys[dir === 1 ? 'sig/s2r' : 'sig/r2s']);

async function code(p: Promise<unknown> | (() => unknown)): Promise<string | undefined> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    expect(e).toBeInstanceOf(ProtocolError);
    return (e as ProtocolError).code;
  }
  return undefined;
}

describe('totalChunks', () => {
  it.each(fv.totalChunksTable as [number, number][])('size %d -> %d', (size, n) => {
    expect(totalChunks(size)).toBe(n);
  });
  it('uses frame.chunkPlaintext', () => {
    expect(totalChunks(P.frame.chunkPlaintext)).toBe(1);
    expect(totalChunks(P.frame.chunkPlaintext + 1)).toBe(2);
  });
});

describe('nonces and AAD', () => {
  it('per-chunk vectors', () => {
    for (const f of fv.files) {
      for (const c of f.chunks) {
        expect(toHex(dataNonce(c.epoch, c.chunkIdx))).toBe(c.nonceHex);
        expect(toHex(dataNonce(c.epoch, BigInt(c.chunkIdx)))).toBe(c.nonceHex);
        expect(toHex(dataAad(hex(c.headerHex), hex(f.fileIdHex), f.totalChunks, f.size))).toBe(c.aadHex);
      }
    }
  });
  it('file larger than 4 GiB encodes size and index as u64', () => {
    const l = fv.largeFile;
    expect(toHex(dataNonce(l.epoch, l.chunkIdx))).toBe(l.nonceHex);
    expect(toHex(dataAad(hex(l.headerHex), hex(l.fileIdHex), l.totalChunks, l.size))).toBe(l.aadHex);
  });
  it('ctrl and sig nonces', () => {
    for (const c of cv.cases) expect(toHex(seqNonce(c.dirTag, BigInt(c.seq)))).toBe(c.nonceHex);
  });
});

describe('sealData / openData', () => {
  for (const f of fv.files) {
    it(`file ${f.fileIdx} (size ${f.size}): every chunk byte-exact and round-trips`, async () => {
      for (const c of f.chunks) {
        const plaintext = vectorPlaintext(f.fileIdx, c.chunkIdx * P.frame.chunkPlaintext, c.plaintextLen);
        const frame = await sealData({
          fileKey: hex(f.fileKeyHex),
          fileId: hex(f.fileIdHex),
          fileIdx: f.fileIdx,
          epoch: c.epoch,
          chunkIdx: c.chunkIdx,
          fileSize: f.size,
          plaintext,
        });
        expect(frame.length).toBe(c.frameLen);
        expect(sha256Hex(frame)).toBe(c.frameSha256);
        if (c.frameHex) expect(toHex(frame)).toBe(c.frameHex);
        const opened = await openData({
          fileKey: hex(f.fileKeyHex),
          fileId: hex(f.fileIdHex),
          fileSize: f.size,
          frame,
        });
        expect(opened.plaintext).toEqual(plaintext);
        expect(opened.header.isFinal).toBe(c.isFinal);
        expect(opened.header.epoch).toBe(c.epoch);
      }
    });
  }

  const dataNegs = neg.cases.filter((c: any) => c.kind === 'data');
  it.each(
    dataNegs.map((c: any) => [c.name, c.code, c.fileIdx, c.frameHex]) as [string, string, number, string][],
  )('%s -> %s', async (_n, want, fileIdx, fh) => {
    const f = fv.files[fileIdx as number];
    const got = await code(
      openData({
        fileKey: hex(f.fileKeyHex),
        fileId: hex(f.fileIdHex),
        fileSize: f.size,
        frame: hex(fh as string),
      }),
    );
    expect(got).toBe(want);
  });

  it('a frame from another file (splice) fails authentication', async () => {
    const a = fv.files[1];
    const b = fv.files[2];
    const frame = hex(a.chunks[0].frameHex);
    expect(
      await code(openData({ fileKey: hex(b.fileKeyHex), fileId: hex(b.fileIdHex), fileSize: a.size, frame })),
    ).toBe('auth_failed');
  });

  it('a frame claiming another file size fails authentication', async () => {
    const f = fv.files[1];
    const frame = hex(f.chunks[0].frameHex);
    expect(
      await code(openData({ fileKey: hex(f.fileKeyHex), fileId: hex(f.fileIdHex), fileSize: 2, frame })),
    ).toBe('auth_failed');
  });
});

describe('sealCtrl / openCtrl', () => {
  it.each(
    cv.cases.map((c: any) => [c.dirTag, c.seq, c.plaintextJson, c.frameHex]) as [
      DirTag,
      string,
      string,
      string,
    ][],
  )('dir %d seq %s %s', async (dir, seq, json, fh) => {
    const msg = JSON.parse(json as string);
    const frame = await sealCtrl(ctrlKey(dir as DirTag), dir as DirTag, BigInt(seq as string), msg);
    expect(toHex(frame)).toBe(fh);
    const opened = await openCtrl(ctrlKey(dir as DirTag), dir as DirTag, frame, BigInt(seq as string));
    expect(opened.seq).toBe(BigInt(seq as string));
    expect(opened.msg).toEqual(msg);
  });

  it('replay: seq below minSeq', async () => {
    const r = neg.cases.find((c: any) => c.kind === 'ctrl');
    expect(await code(openCtrl(ctrlKey(1), 1, hex(r.frameHex), BigInt(r.minSeq)))).toBe('replay');
  });

  it('wrong direction key or tag fails authentication', async () => {
    const c = cv.cases[0];
    expect(await code(openCtrl(ctrlKey(2), 2, hex(c.frameHex), 0n))).toBe('auth_failed');
  });

  it('a DATA frame is not a CTRL frame', async () => {
    const f = fv.files[1];
    expect(await code(openCtrl(ctrlKey(1), 1, hex(f.chunks[0].frameHex), 0n))).toBe('bad_type');
  });
});

describe('signalling payloads', () => {
  it.each(sv.plain.map((p: any) => [p.json, p.d]) as [string, string][])('plain %s', (json, d) => {
    expect(encodePlainSig(JSON.parse(json as string))).toBe(d);
    const dec = decodeSig(d as string);
    expect(dec).toEqual({ kind: 0, msg: JSON.parse(json as string) });
  });

  it.each(sv.sealed.map((s: any) => [s.dirTag, s.seq, s.json, s.d]) as [DirTag, string, string, string][])(
    'sealed dir %d seq %s %s',
    async (dir, seq, json, d) => {
      const slot = hex(hs.slotId);
      const msg = JSON.parse(json as string);
      expect(await sealSig(sigKey(dir as DirTag), slot, dir as DirTag, BigInt(seq as string), msg)).toBe(d);
      const dec = decodeSig(d as string);
      expect(dec.kind).toBe(1);
      if (dec.kind !== 1) return;
      expect(dec.seq).toBe(BigInt(seq as string));
      expect(await openSig(sigKey(dir as DirTag), slot, dir as DirTag, dec.seq, dec.ct)).toEqual(msg);
    },
  );

  it('sealed payload with a tampered seq fails authentication', async () => {
    const s = sv.sealed[0];
    const dec = decodeSig(s.d);
    if (dec.kind !== 1) throw new Error('expected sealed');
    expect(await code(openSig(sigKey(s.dirTag), hex(hs.slotId), s.dirTag, dec.seq + 1n, dec.ct))).toBe(
      'auth_failed',
    );
  });

  it.each(sv.badKind as string[])('unknown kind byte %s -> bad_kind', async (d) => {
    expect(await code(() => decodeSig(d))).toBe('bad_kind');
  });
});
