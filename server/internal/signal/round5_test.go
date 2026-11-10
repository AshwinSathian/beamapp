package signal

import (
	"bufio"
	"context"
	"fmt"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"beamapp/server/internal/slots"
	"beamapp/server/internal/testutil"
)

// rawUpgrade opens a WebSocket at TCP level and returns the conn; never answers a close.
func rawUpgrade(t *testing.T, e *env, ip string) net.Conn {
	addr := strings.TrimPrefix(e.url, "ws://")
	nc, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { nc.Close() })
	fmt.Fprintf(nc, "GET / HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nCF-Connecting-Ip: %s\r\n\r\n", addr, ip)
	br := bufio.NewReader(nc)
	resp, err := http.ReadResponse(br, nil)
	if err != nil || resp.StatusCode != 101 {
		t.Fatalf("upgrade %v %v", resp, err)
	}
	return nc
}

func timeToEOF(nc net.Conn) time.Duration {
	start := time.Now()
	buf := make([]byte, 4096)
	nc.SetReadDeadline(time.Now().Add(30 * time.Second))
	for {
		if _, err := nc.Read(buf); err != nil {
			return time.Since(start)
		}
	}
}

func TestRejectClosesTCPWithinGrace(t *testing.T) {
	e := newEnv(t)
	for i := 0; i < maxPreJoinPerIP; i++ {
		e.dialFrom("198.51.100.9")
	}
	time.Sleep(200 * time.Millisecond)
	nc := rawUpgrade(t, e, "198.51.100.9") // never answers the close
	if d := timeToEOF(nc); d > 1500*time.Millisecond {
		t.Fatalf("rate_limited reject held the socket for %v, want about rejectGrace", d)
	}
}

// Drain's post-ctx bound holds even when a bad_message reject already owns the connection's close.
func TestDrainBoundedDuringReject(t *testing.T) {
	e := newEnv(t)
	sl, stok, _ := e.store.Create("203.0.113.1", false, "")
	s := e.dial()
	send(t, s, join(sl.ID, slots.Sender, stok))
	recv(t, s)
	nc := rawUpgrade(t, e, "198.51.100.7")
	nc.Write([]byte{0x81, 0x81, 0, 0, 0, 0, 'x'}) // bad first message, then silent
	time.Sleep(100 * time.Millisecond)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	start := time.Now()
	e.hub.Drain(ctx)
	if d := time.Since(start); d > 4500*time.Millisecond {
		t.Fatalf("Drain took %v after ctx, want <= %v", d, drainCloseGrace+drainFinalWait)
	}
	e.hub.mu.Lock()
	n := len(e.hub.conns)
	e.hub.mu.Unlock()
	if n != 0 {
		t.Fatalf("%d conns left", n)
	}
}

// The /48 cap evicts the oldest pre-join socket of that /48 instead of refusing the newcomer.
func TestNet48CapEvictsOldest(t *testing.T) {
	e := newEnv(t)
	var cs []*websocket.Conn
	for i := 0; i < maxPreJoinPerNet48; i++ {
		cs = append(cs, e.dialFrom(fmt.Sprintf("2001:db8:1:%x::1", i+1))) // distinct /64s, one /48
	}
	testutil.Eventually(t, 3*time.Second, "registered", func() bool { return e.preLen() == maxPreJoinPerNet48 })
	n := e.dialFrom("2001:db8:1:ff::1")
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var first msg
	if err := wsjson.Read(ctx, cs[0], &first); err != nil || first["code"] != "rate_limited" {
		t.Fatalf("oldest: %v %v", first, err)
	}
	_ = n // the newcomer stays registered
	if got := e.preLen(); got != maxPreJoinPerNet48 {
		t.Fatalf("pre-join %d, want %d", got, maxPreJoinPerNet48)
	}
}
