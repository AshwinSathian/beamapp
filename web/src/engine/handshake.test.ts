// ENG-HANDSHAKE. Vectors: testdata/vectors/handshake.json. Spec: docs/spec/crypto.md 2-4, 8-9.
import { describe, expect, it } from 'vitest';
import { HandshakeError } from './errors';
import {
  LABELS,
  confirmTag,
  deriveKeySchedule,
  ecdh,
  generateEphemeral,
  importPeerPublic,
  sasEmoji,
  sasIndices,
  transcriptHash,
  verifyConfirm,
} from './handshake';
import { hex, importVectorPrivate, toHex, vec } from './testing/vectors';

const hs = vec('handshake');
const input = () => ({
  kLink: hex(hs.kLink),
  slotId: hex(hs.slotId),
  pkS: hex(hs.pkS),
  pkR: hex(hs.pkR),
  ikm: hex(hs.ikm),
});

describe('handshake', () => {
  it('LABELS are exactly the crypto.md 3 table, in order', () => {
    expect([...LABELS]).toEqual([
      'sig/s2r',
      'sig/r2s',
      'ctrl/s2r',
      'ctrl/r2s',
      'data/s2r',
      'conf/s',
      'conf/r',
      'commit',
      'sas',
    ]);
  });

  it('ecdh gives the same 32-byte IKM on both sides', async () => {
    const s = await importVectorPrivate(hs.senderPriv.jwk);
    const r = await importVectorPrivate(hs.recvPriv.jwk);
    expect(toHex(await ecdh(s, hex(hs.pkR)))).toBe(hs.ikm);
    expect(toHex(await ecdh(r, hex(hs.pkS)))).toBe(hs.ikm);
  });

  it('transcriptHash', async () => {
    expect(toHex(await transcriptHash(hex(hs.slotId), hex(hs.pkS), hex(hs.pkR)))).toBe(hs.th);
  });

  it('deriveKeySchedule: th, prk and every label key', async () => {
    const ks = await deriveKeySchedule(input());
    expect(toHex(ks.th)).toBe(hs.th);
    expect(toHex(ks.prk)).toBe(hs.prk);
    for (const l of LABELS) expect(toHex(ks.keys[l])).toBe(hs.keys[l]);
  });

  it('confirm tags and verification', async () => {
    const ks = await deriveKeySchedule(input());
    expect(toHex(await confirmTag(ks, 's'))).toBe(hs.confS);
    expect(toHex(await confirmTag(ks, 'r'))).toBe(hs.confR);
    expect(await verifyConfirm(ks, 's', hex(hs.confS))).toBe(true);
    expect(await verifyConfirm(ks, 'r', hex(hs.confR))).toBe(true);
    expect(await verifyConfirm(ks, 's', hex(hs.confR))).toBe(false); // wrong role
    const bad = hex(hs.confS);
    bad[31]! ^= 1;
    expect(await verifyConfirm(ks, 's', bad)).toBe(false);
    expect(await verifyConfirm(ks, 's', hex(hs.confS).slice(0, 31))).toBe(false);
  });

  it('a different K_link (server without the link secret) breaks confirmation', async () => {
    const ks = await deriveKeySchedule({ ...input(), kLink: new Uint8Array(16) });
    expect(await verifyConfirm(ks, 's', hex(hs.confS))).toBe(false);
  });

  it('sas indices and emoji', async () => {
    const ks = await deriveKeySchedule(input());
    expect(sasIndices(ks)).toEqual(hs.sasIndices);
    expect(sasEmoji(ks)).toEqual(hs.sasEmoji);
  });

  it('generateEphemeral: non-extractable private key, 65-byte uncompressed public point', async () => {
    const e = await generateEphemeral();
    expect(e.privateKey.extractable).toBe(false);
    expect(e.publicRaw).toHaveLength(65);
    expect(e.publicRaw[0]).toBe(0x04);
    const peer = await generateEphemeral();
    expect(toHex(await ecdh(e.privateKey, peer.publicRaw))).toBe(
      toHex(await ecdh(peer.privateKey, e.publicRaw)),
    );
  });

  it.each([
    ['wrong length', new Uint8Array(64).fill(4)],
    [
      // A real SEC1 compressed point (0x02/0x03 by Y parity || X). WebCrypto may accept it; the spec does not.
      'compressed form',
      (() => {
        const pk = hex(hs.pkS);
        const out = new Uint8Array(33);
        out[0] = pk[64]! % 2 ? 0x03 : 0x02;
        out.set(pk.slice(1, 33), 1);
        return out;
      })(),
    ],
    [
      'not on the curve',
      (() => {
        const b = new Uint8Array(65);
        b[0] = 4;
        return b;
      })(),
    ],
  ])('importPeerPublic rejects %s with HandshakeError(bad_public_key)', async (_n, raw) => {
    await expect(importPeerPublic(raw)).rejects.toSatisfy(
      (e: unknown) => e instanceof HandshakeError && e.code === 'bad_public_key',
    );
  });

  it('importPeerPublic accepts a valid point', async () => {
    await expect(importPeerPublic(hex(hs.pkR))).resolves.toBeDefined();
  });
});
