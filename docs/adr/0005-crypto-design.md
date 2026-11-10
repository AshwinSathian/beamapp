# ADR-0005: Handshake and encryption

Status: accepted, 2026-11-10

## Decision
Ephemeral ECDH P-256 per handshake, mixed with a 128-bit link secret from the URL fragment as the HKDF salt.
HKDF is built from HMAC-SHA-256 (WebCrypto's HKDF cannot separate extract and expand). Mutual key confirmation
before any sealed message. Signalling payloads (SDP, ICE) sealed with directional keys and monotonic sequence
numbers. File data: AES-256-GCM with a per-file key, nonce `epoch || chunkIdx`, AAD binding header, file id,
total chunks and size; final chunk flagged in the authenticated header. Key commitment value checked on every new
data channel. Exact construction: docs/spec/crypto.md. Vectors: tools/vectors.

## Rejected
- Link key alone: no forward secrecy; leaked links decrypt recorded traffic.
- SPAKE2/CPace short codes in v1: no audited browser implementation; hand-rolling a PAKE is the wrong risk.
- Relying on DTLS only: the server could swap fingerprints in SDP.
- Whole-file SHA-256: WebCrypto cannot hash a stream; the AEAD chain already proves bytes.
- Compression: large files are already compressed; CompressionStream would cap LAN speed.
