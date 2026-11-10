// Command vectors writes the BeamApp crypto and protocol test vectors to testdata/vectors.
//
// It is the reference implementation of docs/spec/crypto.md and docs/spec/protocol.md (frames, control and
// signalling encodings), using only the Go standard library. The TypeScript engine must reproduce every byte.
// Inputs are fixed, so output is deterministic: running it twice yields identical files.
//
//	go run ./tools/vectors -out testdata/vectors -emoji spec/emoji.json
package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
)

const (
	headerLen      = 24
	tagLen         = 16
	chunkPlaintext = 65496
	typeData       = 1
	typeCtrl       = 2
)

var labels = []string{"sig/s2r", "sig/r2s", "ctrl/s2r", "ctrl/r2s", "data/s2r", "conf/s", "conf/r", "commit", "sas"}

// ---------- primitives (crypto.md 1) ----------

func sha(parts ...[]byte) []byte {
	h := sha256.New()
	for _, p := range parts {
		h.Write(p)
	}
	return h.Sum(nil)
}

func mac(key []byte, parts ...[]byte) []byte {
	m := hmac.New(sha256.New, key)
	for _, p := range parts {
		m.Write(p)
	}
	return m.Sum(nil)
}

func u32(n uint32) []byte  { b := make([]byte, 4); binary.BigEndian.PutUint32(b, n); return b }
func u64(n uint64) []byte  { b := make([]byte, 8); binary.BigEndian.PutUint64(b, n); return b }
func b64u(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }
func hx(b []byte) string   { return hex.EncodeToString(b) }
func cat(parts ...[]byte) []byte {
	return bytes.Join(parts, nil)
}

func seal(key, nonce, aad, pt []byte) []byte {
	blk, err := aes.NewCipher(key)
	must(err)
	g, err := cipher.NewGCM(blk)
	must(err)
	return g.Seal(nil, nonce, pt, aad)
}

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

// ---------- key schedule (crypto.md 3) ----------

type schedule struct {
	th, ikm, prk []byte
	keys         map[string][]byte
}

func derive(kLink, slotID, pkS, pkR, ikm []byte) schedule {
	th := sha([]byte("beam/v1"), slotID, pkS, pkR)
	prk := mac(kLink, ikm)
	keys := map[string][]byte{}
	for _, l := range labels {
		keys[l] = mac(prk, []byte("beam/v1/"+l), th, []byte{0x01})
	}
	return schedule{th: th, ikm: ikm, prk: prk, keys: keys}
}

func fileKey(dataKey, fileID []byte) []byte {
	return mac(dataKey, []byte("beam/v1/file"), fileID, []byte{0x01})
}

// ---------- frames (protocol.md 4) ----------

func header(typ, flags byte, fileIdx, epoch uint32, chunkIdx uint64, ctLen uint32) []byte {
	return cat([]byte{1, typ, flags, 0}, u32(fileIdx), u32(epoch), u64(chunkIdx), u32(ctLen))
}

func totalChunks(size uint64) uint64 {
	if size == 0 {
		return 1
	}
	return (size + chunkPlaintext - 1) / chunkPlaintext
}

func totalChunksTable(sizes []uint64) [][2]uint64 {
	out := [][2]uint64{}
	for _, s := range sizes {
		out = append(out, [2]uint64{s, totalChunks(s)})
	}
	return out
}

func dataNonce(epoch uint32, chunkIdx uint64) []byte { return cat(u32(epoch), u64(chunkIdx)) }
func seqNonce(dir uint32, seq uint64) []byte         { return cat(u32(dir), u64(seq)) }

func dataAAD(hdr, fileID []byte, total, size uint64) []byte {
	return cat([]byte("beam/v1/data"), hdr, fileID, u64(total), u64(size))
}

// sealDataFrame seals with an explicit isFinal flag so negative vectors can lie about it.
func sealDataFrame(fk, fileID []byte, fileIdx, epoch uint32, chunkIdx uint64, size uint64, pt []byte, final bool) (hdr, nonce, aad, frame []byte) {
	var flags byte
	if final {
		flags = 1
	}
	hdr = header(typeData, flags, fileIdx, epoch, chunkIdx, uint32(len(pt)+tagLen))
	nonce = dataNonce(epoch, chunkIdx)
	aad = dataAAD(hdr, fileID, totalChunks(size), size)
	return hdr, nonce, aad, cat(hdr, seal(fk, nonce, aad, pt))
}

func sealCtrlFrame(key []byte, dir uint32, seq uint64, pt []byte) (hdr, nonce, aad, frame []byte) {
	hdr = header(typeCtrl, 0, 0, 0, seq, uint32(len(pt)+tagLen))
	nonce = seqNonce(dir, seq)
	aad = cat([]byte("beam/v1/ctrl"), hdr)
	return hdr, nonce, aad, cat(hdr, seal(key, nonce, aad, pt))
}

func sealSig(key, slotID []byte, dir uint32, seq uint64, pt []byte) string {
	nonce := seqNonce(dir, seq)
	aad := cat([]byte("beam/v1/sig"), slotID, u32(dir), u64(seq))
	return b64u(cat([]byte{0x01}, u64(seq), seal(key, nonce, aad, pt)))
}

func plainSig(pt []byte) string { return b64u(cat([]byte{0x00}, pt)) }

// ---------- JSON with fixed key order, byte-compatible with JSON.stringify ----------

// kv is an ordered object: keys appear in the order given ("type" first, then protocol.md table order).
type kv []any // alternating key, value

func jsonOf(v any) []byte {
	var buf bytes.Buffer
	writeJSON(&buf, v)
	return buf.Bytes()
}

func writeJSON(buf *bytes.Buffer, v any) {
	switch t := v.(type) {
	case kv:
		buf.WriteByte('{')
		for i := 0; i < len(t); i += 2 {
			if i > 0 {
				buf.WriteByte(',')
			}
			writeJSON(buf, t[i].(string))
			buf.WriteByte(':')
			writeJSON(buf, t[i+1])
		}
		buf.WriteByte('}')
	case []any:
		buf.WriteByte('[')
		for i, e := range t {
			if i > 0 {
				buf.WriteByte(',')
			}
			writeJSON(buf, e)
		}
		buf.WriteByte(']')
	case nil:
		buf.WriteString("null")
	default:
		// Strings, numbers, bools. No HTML escaping, matching JSON.stringify for the inputs used here
		// (no lone surrogates, no U+2028/U+2029).
		enc := json.NewEncoder(buf)
		enc.SetEscapeHTML(false)
		must(enc.Encode(t))
		buf.Truncate(buf.Len() - 1) // drop Encoder's newline
	}
}

// ---------- fixed inputs ----------

func fixed(label string, n int) []byte { return sha([]byte("beamapp test vector " + label))[:n] }

func privKey(label string) *ecdh.PrivateKey {
	k, err := ecdh.P256().NewPrivateKey(fixed(label, 32))
	must(err)
	return k
}

// plaintextByte is the content of file fileIdx at offset off. The TS tests regenerate it with the same formula.
func plaintextByte(fileIdx int, off uint64) byte { return byte((off*31 + uint64(fileIdx)*7) & 0xff) }

func plaintext(fileIdx int, off, n uint64) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = plaintextByte(fileIdx, off+uint64(i))
	}
	return b
}

// ---------- output ----------

type obj = map[string]any // map keys are sorted by encoding/json: stable output

func write(dir, name string, v any) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	must(enc.Encode(v))
	must(os.WriteFile(filepath.Join(dir, name), buf.Bytes(), 0o644))
}

func main() {
	out := flag.String("out", "testdata/vectors", "output directory")
	emojiPath := flag.String("emoji", "spec/emoji.json", "path to spec/emoji.json")
	flag.Parse()
	must(generate(*out, *emojiPath))
	fmt.Println("vectors written to", *out)
}

func generate(dir, emojiPath string) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	raw, err := os.ReadFile(emojiPath)
	if err != nil {
		return err
	}
	var emoji []string
	if err := json.Unmarshal(raw, &emoji); err != nil {
		return err
	}

	// Handshake.
	eS, eR := privKey("sender ephemeral"), privKey("receiver ephemeral")
	pkS, pkR := eS.PublicKey().Bytes(), eR.PublicKey().Bytes()
	ikmS, err := eS.ECDH(eR.PublicKey())
	must(err)
	ikmR, err := eR.ECDH(eS.PublicKey())
	must(err)
	if !bytes.Equal(ikmS, ikmR) {
		return fmt.Errorf("ecdh mismatch")
	}
	kLink, slotID := fixed("k_link", 16), fixed("slot id", 16)
	ks := derive(kLink, slotID, pkS, pkR, ikmS)
	keyHex := obj{}
	for _, l := range labels {
		keyHex[l] = hx(ks.keys[l])
	}
	sas := ks.keys["sas"][:5]
	sasIdx, sasEmoji := []int{}, []string{}
	for _, b := range sas {
		sasIdx = append(sasIdx, int(b))
		sasEmoji = append(sasEmoji, emoji[b])
	}
	jwk := func(k *ecdh.PrivateKey) obj {
		pub := k.PublicKey().Bytes()
		return obj{"kty": "EC", "crv": "P-256", "d": b64u(k.Bytes()), "x": b64u(pub[1:33]), "y": b64u(pub[33:65])}
	}
	write(dir, "handshake.json", obj{
		"comment":    "crypto.md 2-4, 8-9. Private keys are fixed test scalars; import the JWKs as ECDH P-256 keys.",
		"kLink":      hx(kLink),
		"slotId":     hx(slotID),
		"senderPriv": obj{"scalarHex": hx(eS.Bytes()), "jwk": jwk(eS)},
		"recvPriv":   obj{"scalarHex": hx(eR.Bytes()), "jwk": jwk(eR)},
		"pkS":        hx(pkS),
		"pkR":        hx(pkR),
		"th":         hx(ks.th),
		"ikm":        hx(ks.ikm),
		"prk":        hx(ks.prk),
		"keys":       keyHex,
		"confS":      hx(mac(ks.keys["conf/s"], ks.th)),
		"confR":      hx(mac(ks.keys["conf/r"], ks.th)),
		"sasIndices": sasIdx,
		"sasEmoji":   sasEmoji,
		"commitB64u": b64u(ks.keys["commit"]),
	})

	// Files.
	dataKey := ks.keys["data/s2r"]
	sizes := []uint64{0, 1, 65495, 65496, 65497, 200000}
	files := []any{}
	for i, size := range sizes {
		fileID := fixed(fmt.Sprintf("file id %d", i), 16)
		fk := fileKey(dataKey, fileID)
		total := totalChunks(size)
		chunks := []any{}
		for c := uint64(0); c < total; c++ {
			off := c * chunkPlaintext
			n := min(uint64(chunkPlaintext), size-off)
			for _, epoch := range []uint32{0, 7} {
				if epoch == 7 && c != total-1 {
					continue // one re-send case per file: the final chunk under a later epoch
				}
				hdr, nonce, aad, frame := sealDataFrame(fk, fileID, uint32(i), epoch, c, size, plaintext(i, off, n), c == total-1)
				ch := obj{
					"chunkIdx": c, "epoch": epoch, "isFinal": c == total-1, "plaintextLen": n,
					"headerHex": hx(hdr), "nonceHex": hx(nonce), "aadHex": hx(aad),
					"frameLen": len(frame), "frameSha256": hx(sha(frame)),
				}
				if len(frame) <= 1024 {
					ch["frameHex"] = hx(frame)
				}
				chunks = append(chunks, ch)
			}
		}
		files = append(files, obj{"fileIdx": i, "fileIdHex": hx(fileID), "size": size, "totalChunks": total, "fileKeyHex": hx(fk), "chunks": chunks})
	}
	// Large-offset AAD/nonce cases (no ciphertext): sizes above 2^32 must encode as u64.
	bigID := fixed("big file id", 16)
	bigSize := uint64(5_000_000_000)
	bigChunk := totalChunks(bigSize) - 1
	bigHdr := header(typeData, 1, 3, 2, bigChunk, uint32(bigSize-bigChunk*chunkPlaintext+tagLen))
	write(dir, "files.json", obj{
		"comment":          "crypto.md 6 and protocol.md 4. Plaintext byte at offset o of file i is (o*31 + i*7) & 0xff.",
		"chunkPlaintext":   chunkPlaintext,
		"dataKeyHex":       hx(dataKey),
		"files":            files,
		"largeFile":        obj{"fileIdx": 3, "epoch": 2, "fileIdHex": hx(bigID), "size": bigSize, "totalChunks": totalChunks(bigSize), "chunkIdx": bigChunk, "headerHex": hx(bigHdr), "nonceHex": hx(dataNonce(2, bigChunk)), "aadHex": hx(dataAAD(bigHdr, bigID, totalChunks(bigSize), bigSize))},
		"totalChunksTable": totalChunksTable([]uint64{0, 1, 65495, 65496, 65497, 130992, 130993, 9007199254740991}),
	})

	// Control frames (crypto.md 7). Key order: "type" first, then the protocol.md 5 table order.
	commit := b64u(ks.keys["commit"])
	digest := b64u(fixed("blake3 digest", 32))
	ctrlCases := []struct {
		dir uint32
		seq uint64
		msg kv
	}{
		{1, 0, kv{"type", "open", "commit", commit, "proto", 1, "build", "test-build"}},
		{1, 1, kv{"type", "manifest", "page", 0, "pages", 1, "entries", []any{
			kv{"i", 0, "kind", "file", "id", b64u(fixed("file id 0", 16)), "path", "photos/a.jpg", "size", 12345, "mtime", 1731234567000},
			kv{"i", 1, "kind", "dir", "path", "photos/empty"},
			kv{"i", 2, "kind", "file", "id", b64u(fixed("file id 2", 16)), "path", "Ünïcødé/naïve résumé.pdf", "size", 0},
		}}},
		{1, 2, kv{"type", "text", "body", "héllo 👋 \"quoted\" <tag> & \\ / done"}},
		{1, 3, kv{"type", "resume", "epoch", 4}},
		{1, 4, kv{"type", "fileFailed", "fileIdx", 2, "reason", "changed"}},
		{1, 5, kv{"type", "done", "digests", []any{kv{"fileIdx", 0, "blake3", digest}}}},
		{1, 6, kv{"type", "done"}},
		{1, 4294967301, kv{"type", "cancel", "reason", "user"}},
		{2, 0, kv{"type", "open", "commit", commit, "proto", 1, "build", "test-build"}},
		{2, 1, kv{"type", "accept", "window", 256, "verify", true}},
		{2, 2, kv{"type", "ack", "fileIdx", 0, "next", 16}},
		{2, 3, kv{"type", "position", "fileIdx", 1, "next", 0}},
		{2, 4, kv{"type", "decline"}},
		{2, 5, kv{"type", "fileFailed", "fileIdx", 1, "reason", "write_failed"}},
	}
	ctrl := []any{}
	for _, c := range ctrlCases {
		key := ks.keys["ctrl/s2r"]
		if c.dir == 2 {
			key = ks.keys["ctrl/r2s"]
		}
		pt := jsonOf(c.msg)
		hdr, nonce, aad, frame := sealCtrlFrame(key, c.dir, c.seq, pt)
		ctrl = append(ctrl, obj{"dirTag": c.dir, "seq": fmt.Sprint(c.seq), "plaintextJson": string(pt), "plaintextHex": hx(pt), "headerHex": hx(hdr), "nonceHex": hx(nonce), "aadHex": hx(aad), "frameHex": hx(frame)})
	}
	write(dir, "ctrl.json", obj{
		"comment":  "crypto.md 7. seq is a decimal string (may exceed 2^53). plaintextJson is JSON.stringify of an object built with keys in this order.",
		"keyOrder": "type first, then fields in the order of the protocol.md section 5 table (manifest entries: i, kind, id, path, size, mtime)",
		"cases":    ctrl,
	})

	// Signalling payloads (crypto.md 5, protocol.md 3).
	plain := []any{}
	for _, m := range []kv{
		{"type", "hello", "pk", b64u(pkS), "proto", 1, "build", "test-build"},
		{"type", "hello", "pk", b64u(pkR), "proto", 1, "build", "test-build"},
		{"type", "confirm", "tag", b64u(mac(ks.keys["conf/s"], ks.th))},
	} {
		pt := jsonOf(m)
		plain = append(plain, obj{"json": string(pt), "d": plainSig(pt)})
	}
	sealedCases := []struct {
		dir uint32
		seq uint64
		msg kv
	}{
		{2, 0, kv{"type", "peerInfo", "label", "Chrome on macOS"}},
		{1, 0, kv{"type", "allow"}},
		{1, 1, kv{"type", "sdp", "sdp", kv{"type", "offer", "sdp", "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\n"}}},
		{2, 1, kv{"type", "sdp", "sdp", kv{"type", "answer", "sdp", "v=0\r\no=- 3 4 IN IP4 127.0.0.1\r\ns=-\r\n"}}},
		{1, 2, kv{"type", "ice", "candidate", kv{"candidate", "candidate:1 1 udp 2122260223 192.0.2.1 54321 typ host", "sdpMid", "0", "sdpMLineIndex", 0}}},
		{2, 2, kv{"type", "ice", "candidate", nil}},
		{2, 3, kv{"type", "needRelay"}},
		{1, 3, kv{"type", "deny"}},
		{1, 4294967296, kv{"type", "cancel", "reason", "user"}},
	}
	sealed := []any{}
	for _, c := range sealedCases {
		key := ks.keys["sig/s2r"]
		if c.dir == 2 {
			key = ks.keys["sig/r2s"]
		}
		pt := jsonOf(c.msg)
		sealed = append(sealed, obj{"dirTag": c.dir, "seq": fmt.Sprint(c.seq), "json": string(pt), "d": sealSig(key, slotID, c.dir, c.seq, pt)})
	}
	write(dir, "sig.json", obj{
		"comment": "crypto.md 5, protocol.md 3. d strings are exact. seq is a decimal string.",
		"plain":   plain,
		"sealed":  sealed,
		"badKind": []string{b64u([]byte{0x02, '{', '}'}), b64u([]byte{0xff})},
	})

	// Bytes helpers.
	b64cases := []any{}
	for _, b := range [][]byte{{}, {0x00}, {0xfb}, {0xfb, 0xff}, {0xfb, 0xff, 0xbf}, {0x00, 0x01, 0x02, 0x03}, []byte("hello world")} {
		b64cases = append(b64cases, obj{"hex": hx(b), "b64u": b64u(b)})
	}
	write(dir, "bytes.json", obj{
		"u32be": []any{
			obj{"n": 0, "hex": hx(u32(0))}, obj{"n": 1, "hex": hx(u32(1))}, obj{"n": 4294967295, "hex": hx(u32(4294967295))},
		},
		"u32beRangeErrors": []float64{-1, 4294967296, 1.5},
		"u64be": []any{
			obj{"n": "0", "hex": hx(u64(0))}, obj{"n": "9007199254740991", "hex": hx(u64(9007199254740991))},
			obj{"n": "18446744073709551615", "hex": hx(u64(18446744073709551615))},
		},
		"u64beRangeErrors": []string{"-1", "18446744073709551616"},
		"b64u":             b64cases,
		"b64uInvalid":      []string{"a===", "ab=", "a", "@@", "ab+/", "abc="},
		"comment":          "u64be n values are decimal strings for BigInt(n). b64uInvalid must throw ProtocolError('bad_base64').",
	})

	// Negative frames. Built from file 1 (size 1, one chunk) and file 5 (size 200000, four chunks).
	fid1 := fixed("file id 1", 16)
	fk1 := fileKey(dataKey, fid1)
	_, _, _, good := sealDataFrame(fk1, fid1, 1, 0, 0, 1, plaintext(1, 0, 1), true)
	fid5 := fixed("file id 5", 16)
	fk5 := fileKey(dataKey, fid5)
	mutate := func(f []byte, fn func([]byte)) []byte { c := append([]byte(nil), f...); fn(c); return c }
	_, _, _, notFinal := sealDataFrame(fk1, fid1, 1, 0, 0, 1, plaintext(1, 0, 1), false)
	_, _, _, earlyFinal := sealDataFrame(fk5, fid5, 5, 0, 0, 200000, plaintext(5, 0, chunkPlaintext), true)
	_, _, _, pastEnd := sealDataFrame(fk5, fid5, 5, 0, 4, 200000, plaintext(5, 0, 10), true)
	_, _, _, shortMid := sealDataFrame(fk5, fid5, 5, 0, 1, 200000, plaintext(5, chunkPlaintext, 100), false)
	tooBig := cat(header(typeData, 0, 0, 0, 0, chunkPlaintext+tagLen+1), make([]byte, chunkPlaintext+tagLen+1))
	_, _, _, ctrl7 := sealCtrlFrame(ks.keys["ctrl/s2r"], 1, 7, jsonOf(kv{"type", "done"}))
	type neg struct {
		Name, Code, Kind string
		File             int
		Frame            []byte
		MinSeq           uint64
	}
	negs := []neg{
		{Name: "flipped ciphertext byte", Code: "auth_failed", File: 1, Frame: mutate(good, func(b []byte) { b[24] ^= 1 })},
		{Name: "flipped tag byte", Code: "auth_failed", File: 1, Frame: mutate(good, func(b []byte) { b[len(b)-1] ^= 0x80 })},
		{Name: "header epoch changed", Code: "auth_failed", File: 1, Frame: mutate(good, func(b []byte) { b[11] = 9 })},
		{Name: "header fileIdx changed", Code: "auth_failed", File: 1, Frame: mutate(good, func(b []byte) { b[7] = 2 })},
		{Name: "isFinal cleared on the only chunk (validly sealed)", Code: "bad_final", File: 1, Frame: notFinal},
		{Name: "isFinal set on first of four chunks (validly sealed)", Code: "bad_final", File: 5, Frame: earlyFinal},
		{Name: "chunkIdx beyond totalChunks (validly sealed)", Code: "bad_chunk", File: 5, Frame: pastEnd},
		{Name: "middle chunk with short plaintext (validly sealed)", Code: "bad_chunk", File: 5, Frame: shortMid},
		{Name: "39 bytes", Code: "short_frame", Kind: "decode", Frame: good[:39]},
		{Name: "short and bad version: length checked first", Code: "short_frame", Kind: "decode", Frame: mutate(good[:30], func(b []byte) { b[0] = 2 })},
		{Name: "version 2", Code: "bad_version", Kind: "decode", Frame: mutate(good, func(b []byte) { b[0] = 2 })},
		{Name: "version 2 and type 9: version checked first", Code: "bad_version", Kind: "decode", Frame: mutate(good, func(b []byte) { b[0] = 2; b[1] = 9 })},
		{Name: "type 3", Code: "bad_type", Kind: "decode", Frame: mutate(good, func(b []byte) { b[1] = 3 })},
		{Name: "type 0", Code: "bad_type", Kind: "decode", Frame: mutate(good, func(b []byte) { b[1] = 0 })},
		{Name: "unknown flag bit 1", Code: "bad_flags", Kind: "decode", Frame: mutate(good, func(b []byte) { b[2] |= 2 })},
		{Name: "reserved byte non-zero", Code: "bad_flags", Kind: "decode", Frame: mutate(good, func(b []byte) { b[3] = 1 })},
		{Name: "ctLen one more than present", Code: "bad_length", Kind: "decode", Frame: mutate(good, func(b []byte) { b[23]++ })},
		{Name: "frame with one extra trailing byte", Code: "bad_length", Kind: "decode", Frame: cat(good, []byte{0})},
		{Name: "ctLen above chunkPlaintext+16", Code: "too_large", Kind: "decode", Frame: tooBig},
		{Name: "CTRL with fileIdx 1", Code: "bad_ctrl_header", Kind: "decode", Frame: mutate(ctrl7, func(b []byte) { b[7] = 1 })},
		{Name: "CTRL with epoch 1", Code: "bad_ctrl_header", Kind: "decode", Frame: mutate(ctrl7, func(b []byte) { b[11] = 1 })},
		{Name: "CTRL with isFinal flag", Code: "bad_ctrl_header", Kind: "decode", Frame: mutate(ctrl7, func(b []byte) { b[2] = 1 })},
		{Name: "CTRL seq 7 opened with minSeq 8", Code: "replay", Kind: "ctrl", Frame: ctrl7, MinSeq: 8},
	}
	negOut := []any{}
	for _, n := range negs {
		o := obj{"name": n.Name, "code": n.Code, "frameHex": hx(n.Frame)}
		switch {
		case n.Kind == "decode":
			o["kind"] = "decode"
		case n.Kind == "ctrl":
			o["kind"] = "ctrl"
			o["dirTag"] = 1
			o["minSeq"] = fmt.Sprint(n.MinSeq)
		default:
			o["kind"] = "data"
			o["fileIdx"] = n.File
		}
		negOut = append(negOut, o)
	}
	write(dir, "negative.json", obj{
		"comment": "kind decode: decodeFrame throws ProtocolError(code). kind data: openData with files.json file fileIdx throws code. kind ctrl: openCtrl(ctrl/s2r key, dirTag, frame, minSeq) throws code.",
		"cases":   negOut,
	})
	return nil
}
