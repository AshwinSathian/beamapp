// Package testutil holds helpers shared by server tests. Imported only from _test.go files.
package testutil

import (
	"io"
	"math/rand/v2"
	"testing"
	"time"
)

// T0 is the fixed start time used by every test clock.
var T0 = time.Date(2026, 11, 10, 12, 0, 0, 0, time.UTC)

// Recover turns a panic (for example "not implemented: SRV-SLOTS") into a test failure so the rest of the
// package's tests still run. Use as the first line of a test: defer testutil.Recover(t)
func Recover(t testing.TB) {
	if r := recover(); r != nil {
		t.Fatalf("panic: %v", r)
	}
}

// Rand is a deterministic randomness source for ids and tokens.
func Rand(seed byte) io.Reader {
	var s [32]byte
	s[0] = seed
	return rand.NewChaCha8(s)
}
