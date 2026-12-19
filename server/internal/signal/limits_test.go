package signal

// FIX-RELAY-LIMITS (audit G1, G2; server.md 1, security.md T12): per-connection message rate, per-slot relay
// budget, and active slots that nobody is attached to.

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"beamapp/server/internal/slots"
	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

func hasErr(got []msg, code string) bool {
	for _, m := range got {
		if m["t"] == "err" && m["code"] == code {
			return true
		}
	}
	return false
}

func TestMessageRateLimit(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	s, _, _ := e.pair()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	// "active" has no reply, so nothing but the limit can close the socket.
	for i := 0; i < 4*spec.P.Signalling.MaxMsgsPerSec; i++ {
		if wsjson.Write(ctx, s, msg{"t": "active"}) != nil {
			break
		}
	}
	code, got := closeStatus(t, s)
	if code != CloseRateLimit || !hasErr(got, "rate_limited") {
		t.Fatalf("close %d %v, want 4008 rate_limited", code, got)
	}
}

func TestMessageRateAllowsBurst(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	s, r, _ := e.pair()
	n := 2 * spec.P.Signalling.MaxMsgsPerSec    // the burst a client may flush on joined
	batch := spec.P.Signalling.QueuePerSlot / 2 // stay under the peer's queue (queue_full is a separate rule)
	for sent := 0; sent < n; sent += batch {
		for i := 0; i < batch && sent+i < n; i++ {
			send(t, s, msg{"t": "msg", "d": "x"})
		}
		for i := 0; i < batch && sent+i < n; i++ {
			if m := recv(t, r); m["t"] != "msg" {
				t.Fatalf("message %d: %v", sent+i, m)
			}
		}
	}
}

func TestRelayBudgetPerSlot(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	e.hub.relayBudget = 30000
	s, r, _ := e.pair()
	d := strings.Repeat("A", 12000)
	send(t, s, msg{"t": "msg", "d": d})
	recv(t, r)
	send(t, r, msg{"t": "msg", "d": d}) // both directions count
	recv(t, s)
	send(t, s, msg{"t": "msg", "d": d}) // 36000 > 30000
	code, got := closeStatus(t, s)
	if code != ClosePolicy || !hasErr(got, "too_large") {
		t.Fatalf("close %d %v, want 1008 too_large", code, got)
	}
}

// closeHook records close reasons per slot.
type closeHook struct {
	mu sync.Mutex
	m  map[slots.ID]string
}

func hookOn(st *slots.Store) *closeHook {
	h := &closeHook{m: map[slots.ID]string{}}
	st.OnClose(func(id slots.ID, reason string) {
		h.mu.Lock()
		h.m[id] = reason
		h.mu.Unlock()
	})
	return h
}

func (h *closeHook) reason(id slots.ID) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.m[id]
}

// activePair pairs two peers, makes the slot active and returns the sender's slot token too.
func (e *env) activePair() (s, r *websocket.Conn, id slots.ID, stok slots.Token) {
	e.t.Helper()
	sl, stok, err := e.store.Create("203.0.113.1", false, "")
	if err != nil {
		e.t.Fatal(err)
	}
	rtok, err := e.store.Claim(sl.ID)
	if err != nil {
		e.t.Fatal(err)
	}
	s, r, id = e.dial(), e.dial(), sl.ID
	send(e.t, s, join(id, slots.Sender, stok))
	recv(e.t, s)
	send(e.t, r, join(id, slots.Receiver, rtok))
	recv(e.t, r)
	send(e.t, s, msg{"t": "active"})
	send(e.t, r, msg{"t": "active"})
	testutil.Eventually(e.t, 2*time.Second, "slot active", func() bool {
		sl, _ := e.store.Get(id)
		return sl.State == slots.Active
	})
	return s, r, id, stok
}

func (e *env) attached(id slots.ID) int {
	e.hub.mu.Lock()
	defer e.hub.mu.Unlock()
	n := 0
	if rm := e.hub.rooms[id]; rm != nil {
		for i := range rm.side {
			if rm.side[i].c != nil {
				n++
			}
		}
	}
	return n
}

var resumeTTL = time.Duration(spec.P.Slot.UnattendedActiveMs) * time.Millisecond // slot.unattendedActiveMs

func TestUnattendedActiveSlotCloses(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	hk := hookOn(e.store)
	s, r, id, _ := e.activePair()
	_ = s.CloseNow()
	_ = r.CloseNow()
	testutil.Eventually(t, 2*time.Second, "both detached", func() bool { return e.attached(id) == 0 })
	e.clock.Advance(resumeTTL - time.Second)
	e.store.Sweep()
	if hk.reason(id) != "" {
		t.Fatalf("closed early: %q", hk.reason(id))
	}
	e.clock.Advance(2 * time.Second)
	e.store.Sweep()
	if hk.reason(id) != "ttl" {
		t.Fatalf("reason %q, want ttl", hk.reason(id))
	}
}

func TestActiveSlotWithOneSideStaysOpen(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	hk := hookOn(e.store)
	_, r, id, _ := e.activePair()
	_ = r.CloseNow()
	testutil.Eventually(t, 2*time.Second, "receiver detached", func() bool { return e.attached(id) == 1 })
	e.clock.Advance(3 * resumeTTL)
	e.store.Sweep()
	if hk.reason(id) != "" {
		t.Fatalf("closed with a socket attached: %q", hk.reason(id))
	}
}

func TestReattachStopsUnattendedTimer(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	hk := hookOn(e.store)
	s, r, id, tok := e.activePair()
	_ = r.CloseNow()
	testutil.Eventually(t, 2*time.Second, "receiver detached", func() bool { return e.attached(id) == 1 })
	_ = s.CloseNow()
	testutil.Eventually(t, 2*time.Second, "both detached", func() bool { return e.attached(id) == 0 })
	e.clock.Advance(resumeTTL - time.Second)
	// The sender comes back with its slot token (the full-join fallback).
	sl, err := e.store.Get(id)
	if err != nil || sl.State != slots.Active {
		t.Fatalf("slot %v %v", sl, err)
	}
	s2 := e.dial()
	send(t, s2, join(id, slots.Sender, tok))
	if m := recv(t, s2); m["t"] != "joined" {
		t.Fatalf("rejoin: %v", m)
	}
	e.clock.Advance(3 * resumeTTL)
	e.store.Sweep()
	if hk.reason(id) != "" {
		t.Fatalf("closed while attached: %q", hk.reason(id))
	}
}
