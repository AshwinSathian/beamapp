# Cryptography specification

Status: locked. Changing anything here needs an ADR, a protocol version bump and regenerated test vectors
(`make vectors`). The reference implementation that produces the vectors is `tools/vectors` (Go standard
library only). The TypeScript implementation in `web/src/engine/` must reproduce every vector byte for byte.

Notation: `||` is concatenation. `u32be(n)` and `u64be(n)` are big-endian unsigned integers of 4 and 8 bytes.
`utf8(s)` is the UTF-8 encoding of `s`. `b64u` is base64url without padding. All lengths are bytes.

## 1. Primitives

| Primitive | Exact choice | WebCrypto call |
|---|---|---|
| Key agreement | ECDH on P-256 | `generateKey({name:'ECDH',namedCurve:'P-256'}, false, ['deriveBits'])`, `deriveBits(..., 256)` |
| Public key encoding | 65-byte uncompressed SEC1 point `0x04 || X || Y` | `exportKey('raw', publicKey)` |
| Hash | SHA-256 | `digest('SHA-256', ...)` |
| MAC and KDF | HMAC-SHA-256 | `importKey('raw', k, {name:'HMAC',hash:'SHA-256'}, false, ['sign'])` |
| AEAD | AES-256-GCM, 96-bit nonce, 128-bit tag | `encrypt({name:'AES-GCM', iv, additionalData, tagLength:128}, ...)` |

No other primitive and no crypto library is used. WebCrypto's built-in HKDF is **not** used, because it
cannot run extract and expand as separate steps. HKDF is built from HMAC exactly as RFC 5869 defines it.

## 2. Inputs

| Name | Size | Origin | Seen by server |
|---|---|---|---|
| `K_link` | 16 | `crypto.getRandomValues` in the sender's browser | never (lives in the URL fragment) |
| `slotId` | 16 | server, random, returned at slot creation | yes |
| `eS`, `eR` | P-256 private keys | each browser, fresh per handshake, non-extractable | never |
| `pkS`, `pkR` | 65 | exported from `eS`, `eR` | yes (public) |

Public keys received from the peer are imported with `importKey('raw', ..., {name:'ECDH',namedCurve:'P-256'})`.
An import failure (not on the curve, wrong length) aborts the handshake with `HandshakeError('bad_public_key')`.

## 3. Key schedule

```
TH   = SHA-256( utf8("beam/v1") || slotId || pkS || pkR )                 32 bytes
IKM  = ECDH(eS, pkR) = ECDH(eR, pkS)                                      32 bytes (x-coordinate)
PRK  = HMAC-SHA256( key = K_link, msg = IKM )                             HKDF-Extract, salt = K_link
key(label) = HMAC-SHA256( key = PRK, msg = utf8("beam/v1/" + label) || TH || 0x01 )
                                                                           HKDF-Expand, one 32-byte block
```

Labels, exhaustive:

| Label | Used for |
|---|---|
| `sig/s2r` | sealing signalling messages sender to receiver |
| `sig/r2s` | sealing signalling messages receiver to sender |
| `ctrl/s2r` | control frames sender to receiver |
| `ctrl/r2s` | control frames receiver to sender |
| `data/s2r` | parent of every per-file data key |
| `conf/s` | sender's key-confirmation MAC key |
| `conf/r` | receiver's key-confirmation MAC key |
| `commit` | key-commitment value |
| `sas` | emoji code bytes |

There is no `data/r2s`: the receiver never sends file data.

## 4. Key confirmation

```
confS = HMAC-SHA256( key = key("conf/s"), msg = TH )
confR = HMAC-SHA256( key = key("conf/r"), msg = TH )
```

Each side sends its own tag in a plain `confirm` signalling message (protocol.md 3.1) and compares the peer's
tag with `ctEqual` (constant-time, length-checked). A mismatch aborts with `HandshakeError('confirm_failed')`
and the UI shows the "link was altered or is not for this transfer" error. Nothing sealed is sent or accepted
before both tags verify.

Why this authenticates: a server substituting public keys produces a different `TH` per side, and without
`K_link` it cannot compute `PRK`. Either way the tags differ.

## 5. Sealed signalling messages

```
dirTag   = 1 for sender to receiver, 2 for receiver to sender
key      = key("sig/s2r") if dirTag = 1, key("sig/r2s") if dirTag = 2
seq      = u64 counter per direction, starts at 0, +1 per message, never reset while these keys live
nonce    = u32be(dirTag) || u64be(seq)                                    12 bytes
aad      = utf8("beam/v1/sig") || slotId || u32be(dirTag) || u64be(seq)
ct       = AES-GCM(key, nonce, aad, utf8(JSON.stringify(message)))         ciphertext || 16-byte tag
wire d   = b64u( 0x01 || u64be(seq) || ct )
```

The opener rejects a `seq` that is not strictly greater than the last accepted `seq` for that direction
(`ProtocolError('replay')`).

## 6. Data frames

Per-file key:

```
fileKey(fileId) = HMAC-SHA256( key = key("data/s2r"), msg = utf8("beam/v1/file") || fileId || 0x01 )
```

`fileId` is 16 random bytes chosen by the sender per file and listed in the manifest.

```
nonce = u32be(epoch) || u64be(chunkIdx)                                   12 bytes
aad   = utf8("beam/v1/data") || header || fileId || u64be(totalChunks) || u64be(fileSize)
ct    = AES-GCM(fileKey, nonce, aad, plaintextChunk)
```

`header` is the 24-byte frame header exactly as sent (protocol.md 4), with `ctLen = plaintextLen + 16` and the
`isFinal` flag set on the last chunk only. `totalChunks = max(1, ceil(fileSize / 65496))`. An empty file is
one chunk with a 0-byte plaintext and `isFinal` set.

`epoch` starts at 0 for a key set and the sender increments it before re-sending anything after a reconnect
(engine.md 6). Combined with fresh keys per handshake, `(key, nonce)` never repeats.

## 7. Control frames

```
dirTag = 1 (sender to receiver, key ctrl/s2r) or 2 (receiver to sender, key ctrl/r2s)
seq    = u64 counter per direction, starts at 0, never reset while these keys live
header = type CTRL, flags 0, fileIdx 0, epoch 0, chunkIdx = seq, ctLen = plaintextLen + 16
nonce  = u32be(dirTag) || u64be(seq)
aad    = utf8("beam/v1/ctrl") || header
ct     = AES-GCM(ctrlKey, nonce, aad, utf8(JSON.stringify(message)))
```

Control and signalling counters are separate (different keys), so their nonces never collide.

## 8. Key commitment

AES-GCM does not commit to its key. The first control frame each side sends on a new data channel is
`open{commit}` with `commit = b64u(key("commit"))`. The peer compares with `ctEqual` before acting on any other
frame. A mismatch closes the connection with `ProtocolError('commit_mismatch')`.

## 9. Emoji code

`key("sas")[0..4]` (first five bytes). Each byte indexes `spec/emoji.json` (256 entries). Shown on the sender's
Allow prompt and the receiver's waiting screen. It does not protect against a leaked link (an attacker holding
`K_link` derives the same code); it is a human cross-check only. See ADR-0007.

## 10. Rules for implementers

- Private keys are generated with `extractable: false` and never leave the worker that created them.
- Every comparison of a MAC, tag or commitment uses `ctEqual`.
- Raw key bytes (`PRK`, `key(label)`, `fileKey`) live only in the crypto worker. The main thread holds
  opaque handles.
- Never log key material, nonces, `K_link`, plaintext, file names or paths.
- Never call `encrypt` twice with the same `(key, nonce)`. Production builds check that each nonce under a
  key is greater than the last one (O(1) per key); debug builds also keep the exact per-key set.
- AES-GCM keys are imported with `importKey('raw', ...)` from the derived key bytes (engine.md 1 explains the
  caching rule and why the test nonce spy depends on raw import).
- All test vectors are in `testdata/vectors/*.json`. If a vector and this document disagree, stop and ask.
