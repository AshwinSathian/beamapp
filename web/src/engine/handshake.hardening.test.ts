// ENG-HANDSHAKE hardening: input lengths and deriveBits failures.
import { describe, expect, it } from 'vitest';
import { HandshakeError } from './errors';
import { ecdh, generateEphemeral, transcriptHash } from './handshake';

describe('handshake hardening', () => {
  const s = new Uint8Array(16);
  const pk = new Uint8Array(65);
  it('transcriptHash rejects wrong lengths', async () => {
    await expect(transcriptHash(new Uint8Array(15), pk, pk)).rejects.toThrow(RangeError);
    await expect(transcriptHash(s, new Uint8Array(64), pk)).rejects.toThrow(RangeError);
    await expect(transcriptHash(s, pk, new Uint8Array(66))).rejects.toThrow(RangeError);
    await expect(transcriptHash(s, pk, pk)).resolves.toHaveLength(32);
  });
  it('ecdh maps a bad peer key to bad_public_key', async () => {
    const a = await generateEphemeral();
    await expect(ecdh(a.privateKey, new Uint8Array(65))).rejects.toBeInstanceOf(HandshakeError);
  });
});
