package signal

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"beamapp/server/internal/slots"
	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

// A socket is either evicted before it attaches (err rate_limited, no room side bound) or it attaches and
// gets "joined" and stays open. Never attached-then-killed (its resume token would be burnt).
func TestEvictionRaceNeverKillsAttached(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	evicted, joined := 0, 0
	for it := 0; it < 6; it++ {
		sl, stok, _ := e.store.Create(fmt.Sprintf("203.0.%d.1", it), false, "")
		j := e.dialFrom(fmt.Sprintf("10.%d.0.1", 100+it))
		testutil.Eventually(t, 3*time.Second, "j registered", func() bool { return e.preLen() == 1 })
		fill := make([]*websocket.Conn, 0, maxPreJoin)
		for i := 0; i < maxPreJoin-1; i++ {
			fill = append(fill, e.dialFrom(fmt.Sprintf("10.%d.%d.1", 100+it, 1+i/maxPreJoinPerIP)))
		}
		testutil.Eventually(t, 5*time.Second, "cap reached", func() bool { return e.preLen() == maxPreJoin })
		done := make(chan *websocket.Conn, 1)
		go func() { done <- e.dialFrom(fmt.Sprintf("10.%d.250.1", 100+it)) }() // evicts the oldest, j
		time.Sleep(time.Duration(it%6) * 150 * time.Microsecond)               // sweeps the join across the eviction
		send(t, j, join(sl.ID, slots.Sender, stok))
		fill = append(fill, <-done)
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		var first msg
		err := wsjson.Read(ctx, j, &first)
		cancel()
		e.hub.mu.Lock()
		attached := e.hub.rooms[sl.ID] != nil && e.hub.rooms[sl.ID].side[0].c != nil
		e.hub.mu.Unlock()
		switch {
		case err == nil && first["t"] == "joined":
			joined++
			send(t, j, msg{"t": "ping"})
			if m := recv(t, j); m["t"] != "pong" {
				t.Fatalf("iter %d: attached socket killed after joined: %v", it, m)
			}
		case err == nil && first["t"] == "err" && first["code"] == "rate_limited":
			evicted++
			if attached {
				t.Fatalf("iter %d: evicted socket is attached", it)
			}
		default:
			t.Fatalf("iter %d: attached=%v first=%v err=%v", it, attached, first, err)
		}
		for _, c := range fill {
			_ = c.CloseNow()
		}
		_ = j.CloseNow()
		testutil.Eventually(t, 5*time.Second, "hub empty", func() bool {
			e.hub.mu.Lock()
			defer e.hub.mu.Unlock()
			return len(e.hub.conns) == 0
		})
	}
	t.Logf("joined %d evicted %d", joined, evicted)
}

// Slow-reader drop: nothing the old socket delivers may follow a frame delivered on resume.
func TestSlowReaderDropKeepsOrder(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	e.hub.writeTimeout = 300 * time.Millisecond
	// This test floods a slow reader on purpose; the relay limits (limits_test.go) are not what it checks.
	e.hub.msgsPerSec, e.hub.relayBudget = 1<<20, 1<<40
	sl, stok, _ := e.store.Create("203.0.113.1", false, "")
	rtok, _ := e.store.Claim(sl.ID)
	s := e.dial()
	send(t, s, join(sl.ID, slots.Sender, stok))
	recv(t, s)
	r := e.dial()
	send(t, r, join(sl.ID, slots.Receiver, rtok))
	resume := recv(t, r)["resume"].(string)
	recv(t, s)

	pad := strings.Repeat("x", 12*1024-16)
	dropped := func() bool {
		e.hub.mu.Lock()
		defer e.hub.mu.Unlock()
		return e.hub.rooms[sl.ID].side[1].c == nil
	}
	n := 0
	for ; n < 5000 && !dropped(); n++ {
		send(t, s, msg{"t": "msg", "d": fmt.Sprintf("%06d%s", n, pad)})
		send(t, s, msg{"t": "ping"})
		for m := recv(t, s); m["t"] != "pong"; m = recv(t, s) {
		}
	}
	if !dropped() {
		t.Fatal("receiver never dropped")
	}
	seqs := func(ms []msg) (out []int) {
		for _, m := range ms {
			if d, ok := m["d"].(string); ok {
				var q int
				fmt.Sscanf(d[:6], "%d", &q)
				out = append(out, q)
			}
		}
		return
	}
	e.hub.mu.Lock()
	pend := len(e.hub.rooms[sl.ID].side[1].pending)
	e.hub.mu.Unlock()
	_, oldMsgs := closeStatus(t, r) // everything the old socket still delivers
	old := seqs(oldMsgs)
	r2 := e.dial()
	send(t, r2, msg{"t": "rejoin", "resume": resume, "proto": spec.P.Protocol.Version, "build": "test"})
	if m := recv(t, r2); m["t"] != "joined" {
		t.Fatalf("rejoin %v", m)
	}
	var all []msg
	for len(seqs(all)) < pend {
		if m := recv(t, r2); m["t"] == "msg" {
			all = append(all, m)
		}
	}
	resumed := seqs(all)
	seq := append(old, resumed...)
	missing := 0
	for i := 1; i < len(seq); i++ {
		if seq[i] <= seq[i-1] {
			t.Fatalf("out of order or replayed: %d after %d (old %d frames, resumed %d)", seq[i], seq[i-1], len(old), len(resumed))
		}
		missing += seq[i] - seq[i-1] - 1
	}
	if missing > 2 {
		t.Fatalf("%d frames missing, want at most the documented discard", missing)
	}
	if seq[len(seq)-1] != n-1 {
		t.Fatalf("last %d, want %d", seq[len(seq)-1], n-1)
	}
}

// Drain returns within drainCloseGrace+drainFinalWait of ctx even when no peer ever reads.
func TestDrainBoundWithSilentPeers(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	for i := 0; i < 3; i++ {
		e.pair() // clients never read again, so no close handshake is ever answered
	}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	start := time.Now()
	e.hub.Drain(ctx)
	if d := time.Since(start); d > 100*time.Millisecond+drainCloseGrace+drainFinalWait+500*time.Millisecond {
		t.Fatalf("Drain took %v", d)
	}
	e.hub.mu.Lock()
	n := len(e.hub.conns)
	e.hub.mu.Unlock()
	if n != 0 {
		t.Fatalf("%d connections left", n)
	}
}
