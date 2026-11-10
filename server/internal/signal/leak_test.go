package signal

import (
	"context"
	"runtime"
	"testing"
	"time"

	"beamapp/server/internal/testutil"
)

// After Drain forces everything closed, the hub leaves no goroutines of its own behind.
func TestDrainLeavesNoGoroutines(t *testing.T) {
	defer testutil.Recover(t)
	base := runtime.NumGoroutine()
	e := newEnv(t)
	s, r, _ := e.pair()
	go closeStatus(t, s) // clients that answer the close handshake, so Drain is not held by the 5 s timeout
	go closeStatus(t, r)
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	e.hub.Drain(ctx)
	e.hub.mu.Lock()
	n := len(e.hub.conns)
	e.hub.mu.Unlock()
	if n != 0 {
		t.Fatalf("%d connections left after Drain", n)
	}
	testutil.Eventually(t, 3*time.Second, "goroutines to exit", func() bool { return runtime.NumGoroutine() <= base+8 })
}
