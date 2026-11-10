package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"unicode/utf8"
)

const emojiPath = "../../spec/emoji.json"

func TestEmojiList(t *testing.T) {
	raw, err := os.ReadFile(emojiPath)
	if err != nil {
		t.Fatal(err)
	}
	var list []string
	if err := json.Unmarshal(raw, &list); err != nil {
		t.Fatal(err)
	}
	if len(list) != 256 {
		t.Fatalf("len = %d, want 256", len(list))
	}
	seen := map[string]bool{}
	for i, e := range list {
		if utf8.RuneCountInString(e) != 1 {
			t.Errorf("entry %d %q is not a single code point (no VS16, ZWJ, flags or modifiers)", i, e)
		}
		if seen[e] {
			t.Errorf("duplicate %q", e)
		}
		seen[e] = true
	}
}

func readDir(t *testing.T, dir string) map[string][]byte {
	t.Helper()
	ents, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	m := map[string][]byte{}
	for _, e := range ents {
		if filepath.Ext(e.Name()) != ".json" {
			continue
		}
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			t.Fatal(err)
		}
		m[e.Name()] = b
	}
	return m
}

// Two runs produce identical bytes, and the committed testdata matches a fresh run.
func TestDeterministicAndCommitted(t *testing.T) {
	a, b := t.TempDir(), t.TempDir()
	if err := generate(a, emojiPath); err != nil {
		t.Fatal(err)
	}
	if err := generate(b, emojiPath); err != nil {
		t.Fatal(err)
	}
	ga, gb, committed := readDir(t, a), readDir(t, b), readDir(t, "../../testdata/vectors")
	if len(ga) != 6 {
		t.Fatalf("expected 6 vector files, got %d", len(ga))
	}
	for name, v := range ga {
		if !bytes.Equal(v, gb[name]) {
			t.Errorf("%s differs between runs", name)
		}
		if !bytes.Equal(v, committed[name]) {
			t.Errorf("testdata/vectors/%s is stale: run make vectors", name)
		}
	}
}

// A few spec invariants checked against the reference itself.
func TestReferenceInvariants(t *testing.T) {
	if totalChunks(0) != 1 || totalChunks(65496) != 1 || totalChunks(65497) != 2 {
		t.Fatal("totalChunks")
	}
	if headerLen+chunkPlaintext+tagLen != 65536 {
		t.Fatal("frame arithmetic")
	}
	h := header(typeData, 1, 2, 3, 4, 5)
	if len(h) != headerLen || h[0] != 1 || h[1] != typeData || h[2] != 1 {
		t.Fatalf("header %x", h)
	}
}
