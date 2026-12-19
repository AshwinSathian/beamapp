package signal

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"beamapp/server/internal/slots"
	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

func (e *env) dialFrom(ip string) *websocket.Conn {
	e.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, e.url, &websocket.DialOptions{HTTPHeader: http.Header{"CF-Connecting-Ip": {ip}}})
	if err != nil {
		e.t.Fatalf("dial: %v", err)
	}
	e.t.Cleanup(func() { _ = c.CloseNow() })
	return c
}

func (e *env) preLen() int {
	e.hub.mu.Lock()
	defer e.hub.mu.Unlock()
	return len(e.hub.preq)
}

// security.md T16: one IP cannot hold more than maxPreJoinPerIP idle sockets.
func TestPreJoinPerIPCap(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	var first *websocket.Conn
	for i := 0; i < maxPreJoinPerIP; i++ {
		c := e.dialFrom("198.51.100.9")
		if first == nil {
			first = c
		}
	}
	testutil.Eventually(t, 3*time.Second, "registered", func() bool { return e.preLen() == maxPreJoinPerIP })
	code, got := closeStatus(t, e.dialFrom("198.51.100.9"))
	if code != CloseRateLimit || len(got) != 1 || got[0]["code"] != "rate_limited" {
		t.Fatalf("close %d msgs %v, want err rate_limited and 4008", code, got)
	}
	// The owner, from another IP, is unaffected.
	sl, stok, _ := e.store.Create("203.0.113.1", false, "")
	o := e.dialFrom("203.0.113.50")
	send(t, o, join(sl.ID, slots.Sender, stok))
	if m := recv(t, o); m["t"] != "joined" {
		t.Fatalf("owner join: %v", m)
	}
}

// At the global cap the oldest idle socket is evicted; the newcomer is never refused.
func TestPreJoinCapEvictsOldest(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	var first *websocket.Conn
	for i := 0; i < maxPreJoin; i++ {
		c := e.dialFrom(fmt.Sprintf("10.1.%d.1", i/maxPreJoinPerIP))
		if first == nil {
			first = c
		}
	}
	testutil.Eventually(t, 5*time.Second, "cap reached", func() bool { return e.preLen() == maxPreJoin })
	sl, stok, _ := e.store.Create("203.0.113.1", false, "")
	o := e.dialFrom("203.0.113.50")
	send(t, o, join(sl.ID, slots.Sender, stok))
	if m := recv(t, o); m["t"] != "joined" {
		t.Fatalf("owner join at cap: %v", m)
	}
	if code, got := closeStatus(t, first); code != CloseRateLimit || len(got) != 1 || got[0]["code"] != "rate_limited" {
		t.Fatalf("oldest: close %d msgs %v, want err rate_limited and 4008", code, got)
	}
	testutil.Eventually(t, 3*time.Second, "pre set shrinks after join", func() bool { return e.preLen() == maxPreJoin-1 })
}

// Q39(3): the slow reader alone is closed; the sender stays open; resume delivers the backlog and the
// message that triggered the drop, in order.
func TestSlowReaderOnlyIsClosed(t *testing.T) {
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
	recv(t, s) // peer present

	pad := strings.Repeat("x", 12*1024-16)
	dropped := func() bool {
		e.hub.mu.Lock()
		defer e.hub.mu.Unlock()
		return e.hub.rooms[sl.ID].side[1].c == nil
	}
	n := 0
	for ; n < 5000 && !dropped(); n++ { // r never reads, so its socket buffers and then its queue fill up
		send(t, s, msg{"t": "msg", "d": fmt.Sprintf("%06d%s", n, pad)})
		send(t, s, msg{"t": "ping"})
		for m := recv(t, s); m["t"] != "pong"; m = recv(t, s) {
			if m["t"] == "err" {
				t.Fatalf("sender got %v", m)
			}
		}
	}
	if !dropped() {
		t.Fatal("receiver never dropped")
	}
	e.hub.mu.Lock()
	pend := len(e.hub.rooms[sl.ID].side[1].pending)
	e.hub.mu.Unlock()
	if pend < 2 || pend > spec.P.Signalling.QueuePerSlot {
		t.Fatalf("pending %d", pend)
	}
	// Sender is still attached and served.
	send(t, s, msg{"t": "ping"})
	for m := recv(t, s); m["t"] != "pong"; m = recv(t, s) {
		if m["t"] == "err" {
			t.Fatalf("sender got %v", m)
		}
	}
	r2 := e.dial()
	send(t, r2, msg{"t": "rejoin", "resume": resume, "proto": spec.P.Protocol.Version, "build": "test"})
	if m := recv(t, r2); m["t"] != "joined" {
		t.Fatalf("rejoin %v", m)
	}
	last, got := -1, 0
	for got < pend {
		m := recv(t, r2)
		if m["t"] == "peer" {
			continue
		}
		var seq int
		fmt.Sscanf(m["d"].(string)[:6], "%d", &seq)
		if seq <= last {
			t.Fatalf("out of order: %d after %d", seq, last)
		}
		last, got = seq, got+1
	}
	if last != n-1 {
		t.Fatalf("last delivered %d, want the triggering message %d", last, n-1)
	}
}
