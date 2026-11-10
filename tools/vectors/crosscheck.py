#!/usr/bin/env python3
"""Independent cross-check of the hash/HMAC parts of testdata/vectors (Python stdlib only).

Recomputes TH, PRK, every label key, confirm tags, SAS, per-file keys, nonces and AADs from the inputs in
the vector files and compares with the Go reference. ECDH and AES-GCM are checked by crosscheck.mjs (Node's
OpenSSL). Run: python3 tools/vectors/crosscheck.py testdata/vectors
"""
import hashlib, hmac, json, math, struct, sys, base64

d = sys.argv[1] if len(sys.argv) > 1 else "testdata/vectors"
H = lambda *p: hashlib.sha256(b"".join(p)).digest()
M = lambda k, *p: hmac.new(k, b"".join(p), hashlib.sha256).digest()
x = bytes.fromhex
LABELS = ["sig/s2r", "sig/r2s", "ctrl/s2r", "ctrl/r2s", "data/s2r", "conf/s", "conf/r", "commit", "sas"]
CHUNK = 65496
checks = 0

def eq(a, b, what):
    global checks
    if a != b:
        sys.exit(f"MISMATCH {what}: {a!r} != {b!r}")
    checks += 1

hs = json.load(open(f"{d}/handshake.json"))
slot, pkS, pkR, ikm, klink = x(hs["slotId"]), x(hs["pkS"]), x(hs["pkR"]), x(hs["ikm"]), x(hs["kLink"])
th = H(b"beam/v1", slot, pkS, pkR); eq(th.hex(), hs["th"], "th")
prk = M(klink, ikm); eq(prk.hex(), hs["prk"], "prk")
keys = {l: M(prk, b"beam/v1/" + l.encode(), th, b"\x01") for l in LABELS}
for l in LABELS: eq(keys[l].hex(), hs["keys"][l], f"key {l}")
eq(M(keys["conf/s"], th).hex(), hs["confS"], "confS")
eq(M(keys["conf/r"], th).hex(), hs["confR"], "confR")
eq(list(keys["sas"][:5]), hs["sasIndices"], "sas")
emoji = json.load(open("spec/emoji.json"))
eq([emoji[i] for i in hs["sasIndices"]], hs["sasEmoji"], "sas emoji")
eq(base64.urlsafe_b64encode(keys["commit"]).rstrip(b"=").decode(), hs["commitB64u"], "commit")

fv = json.load(open(f"{d}/files.json"))
for f in fv["files"]:
    fid = x(f["fileIdHex"]); size = f["size"]
    fk = M(keys["data/s2r"], b"beam/v1/file", fid, b"\x01"); eq(fk.hex(), f["fileKeyHex"], "fileKey")
    total = max(1, math.ceil(size / CHUNK)); eq(total, f["totalChunks"], "totalChunks")
    for c in f["chunks"]:
        n = c["plaintextLen"]
        hdr = bytes([1, 1, 1 if c["isFinal"] else 0, 0]) + struct.pack(">IIQI", f["fileIdx"], c["epoch"], c["chunkIdx"], n + 16)
        eq(hdr.hex(), c["headerHex"], "header")
        eq(struct.pack(">IQ", c["epoch"], c["chunkIdx"]).hex(), c["nonceHex"], "nonce")
        eq((b"beam/v1/data" + hdr + fid + struct.pack(">QQ", total, size)).hex(), c["aadHex"], "aad")
for s, t in fv["totalChunksTable"]:
    eq(max(1, -(-s // CHUNK)), t, f"totalChunks({s})")

for c in json.load(open(f"{d}/ctrl.json"))["cases"]:
    pt = c["plaintextJson"].encode()
    eq(pt.hex(), c["plaintextHex"], "ctrl plaintext")
    hdr = bytes([1, 2, 0, 0]) + struct.pack(">IIQI", 0, 0, int(c["seq"]), len(pt) + 16)
    eq(hdr.hex(), c["headerHex"], "ctrl header")
    eq(struct.pack(">IQ", c["dirTag"], int(c["seq"])).hex(), c["nonceHex"], "ctrl nonce")
    eq((b"beam/v1/ctrl" + hdr).hex(), c["aadHex"], "ctrl aad")
    # the JSON must be what JSON.stringify produces for the same object: compact separators, raw UTF-8
    eq(json.dumps(json.loads(pt), separators=(",", ":"), ensure_ascii=False).encode(), pt, "ctrl json canonical")

print(f"python crosscheck OK: {checks} checks")
