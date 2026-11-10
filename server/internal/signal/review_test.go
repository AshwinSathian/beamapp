package signal

import (
	"context"
	"runtime"
	"testing"
	"time"

	"github.com/coder/websocket"

	"beamapp/server/internal/slots"
	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

// security.md T18: sockets opened while draining must not keep Drain waiting.
func TestDrainNotHeldByIdleSocketsOpenedDuringDrain(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	s, r, _ := e.pair()
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	done := drain(t, e.hub, ctx)
	var idle []*websocket.Conn
	for i := 0; i < 5; i++ {
		idle = append(idle, e.dial()) // never sends join
	}
	for _, c := range append(idle, s, r) {
		if code, _ := closeStatus(t, c); code != CloseRestart {
			t.Fatalf("close %d, want 1012", code)
		}
	}
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("Drain held by idle sockets")
	}
	e.hub.mu.Lock()
	n := len(e.hub.conns)
	e.hub.mu.Unlock()
	if n != 0 {
		t.Fatalf("%d registered sockets after Drain", n)
	}
}

// security.md T16: every upgrade costs a limiter token, even without a join.
func TestIdleSocketsRateLimited(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	for i := 0; i < spec.P.Rate.ClaimJoinPerMinPerIP; i++ {
		e.dial()
	}
	code, got := closeStatus(t, e.dial())
	if code != CloseRateLimit || len(got) != 1 || got[0]["code"] != "rate_limited" {
		t.Fatalf("close %d msgs %v, want err rate_limited and 4008", code, got)
	}
}

// A client that vanishes right after join must never leave its side attached (role_taken forever).
func TestVanishingJoinerLeavesNoAttach(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	for i := 0; i < 10; i++ {
		sl, stok, _ := e.store.Create("203.0.113.7", false, "")
		c := e.dial()
		send(t, c, join(sl.ID, slots.Sender, stok))
		_ = c.CloseNow()
		testutil.Eventually(t, 3*time.Second, "side detached", func() bool {
			e.hub.mu.Lock()
			defer e.hub.mu.Unlock()
			rm := e.hub.rooms[sl.ID]
			return rm == nil || rm.side[0].c == nil
		})
	}
}

// Shutdown goroutines are tracked, so after Drain only a handful of runtime goroutines may differ.
func TestDrainLeavesNoGoroutinesTight(t *testing.T) {
	defer testutil.Recover(t)
	base := runtime.NumGoroutine()
	e := newEnv(t)
	s, r, _ := e.pair()
	go closeStatus(t, s)
	go closeStatus(t, r)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	e.hub.Drain(ctx)
	e.hub.mu.Lock()
	bg := e.hub.bg
	e.hub.mu.Unlock()
	if bg != 0 {
		t.Fatalf("%d shutdown goroutines left", bg)
	}
	testutil.Eventually(t, 3*time.Second, "goroutines to exit", func() bool { return runtime.NumGoroutine() <= base+4 })
}
