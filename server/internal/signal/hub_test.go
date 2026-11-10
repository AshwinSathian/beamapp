package signal

import (
	"context"
	"encoding/base64"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"beamapp/server/internal/clock"
	"beamapp/server/internal/metrics"
	"beamapp/server/internal/slots"
	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

type env struct {
	t     *testing.T
	store *slots.Store
	clock *clock.Fake
	hub   *Hub
	url   string
}

func newEnv(t *testing.T) *env {
	t.Helper()
	c := clock.NewFake(testutil.T0)
	st := slots.New(c, testutil.Rand(7))
	h := NewHub(st, c, metrics.New())
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return &env{t: t, store: st, clock: c, hub: h, url: "ws" + strings.TrimPrefix(srv.URL, "http")}
}

func b64(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

type msg = map[string]any

func (e *env) dial() *websocket.Conn {
	e.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, e.url, nil)
	if err != nil {
		e.t.Fatalf("dial: %v", err)
	}
	c.SetReadLimit(1 << 20)
	e.t.Cleanup(func() { _ = c.CloseNow() })
	return c
}

func send(t *testing.T, c *websocket.Conn, m any) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := wsjson.Write(ctx, c, m); err != nil {
		t.Fatalf("write: %v", err)
	}
}

func recv(t *testing.T, c *websocket.Conn) msg {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	var m msg
	if err := wsjson.Read(ctx, c, &m); err != nil {
		t.Fatalf("read: %v", err)
	}
	return m
}

// closeStatus reads until the connection closes and returns the close code (-1 if it never closed).
func closeStatus(t *testing.T, c *websocket.Conn) (websocket.StatusCode, []msg) {
	t.Helper()
	var got []msg
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for {
		var m msg
		err := wsjson.Read(ctx, c, &m)
		if err != nil {
			return websocket.CloseStatus(err), got
		}
		got = append(got, m)
	}
}

func join(slot slots.ID, role slots.Role, tok slots.Token) msg {
	return msg{"t": "join", "slot": b64(slot[:]), "role": string(role), "tok": b64(tok[:]), "proto": spec.P.Protocol.Version, "build": "test"}
}

// pair creates a claimed slot and attaches both peers.
func (e *env) pair() (s, r *websocket.Conn, id slots.ID) {
	e.t.Helper()
	sl, stok, err := e.store.Create("203.0.113.1", false, "")
	if err != nil {
		e.t.Fatal(err)
	}
	rtok, err := e.store.Claim(sl.ID)
	if err != nil {
		e.t.Fatal(err)
	}
	s = e.dial()
	send(e.t, s, join(sl.ID, slots.Sender, stok))
	if m := recv(e.t, s); m["t"] != "joined" || m["peer"] != false || m["resume"] == "" {
		e.t.Fatalf("sender joined = %v", m)
	}
	r = e.dial()
	send(e.t, r, join(sl.ID, slots.Receiver, rtok))
	if m := recv(e.t, r); m["t"] != "joined" || m["peer"] != true {
		e.t.Fatalf("receiver joined = %v", m)
	}
	if m := recv(e.t, s); m["t"] != "peer" || m["state"] != "present" {
		e.t.Fatalf("sender peer notice = %v", m)
	}
	return s, r, sl.ID
}

func TestSenderJoinMovesToWaiting(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	sl, stok, _ := e.store.Create("203.0.113.1", false, "")
	c := e.dial()
	send(t, c, join(sl.ID, slots.Sender, stok))
	recv(t, c)
	if got, _ := e.store.Get(sl.ID); got.State != slots.Waiting {
		t.Fatalf("state %s, want waiting", got.State)
	}
}

func TestForwardBothWays(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	s, r, _ := e.pair()
	send(t, s, msg{"t": "msg", "d": "AQID-sender"})
	if m := recv(t, r); m["t"] != "msg" || m["d"] != "AQID-sender" {
		t.Fatalf("receiver got %v", m)
	}
	send(t, r, msg{"t": "msg", "d": "BAUG_receiver"})
	if m := recv(t, s); m["t"] != "msg" || m["d"] != "BAUG_receiver" {
		t.Fatalf("sender got %v", m)
	}
}

func TestQueueWhilePeerAbsent(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	sl, stok, _ := e.store.Create("203.0.113.1", false, "")
	s := e.dial()
	send(t, s, join(sl.ID, slots.Sender, stok))
	recv(t, s)
	for _, d := range []string{"one", "two", "three"} {
		send(t, s, msg{"t": "msg", "d": d})
	}
	rtok, _ := e.store.Claim(sl.ID)
	r := e.dial()
	send(t, r, join(sl.ID, slots.Receiver, rtok))
	if m := recv(t, r); m["t"] != "joined" {
		t.Fatalf("joined %v", m)
	}
	for _, want := range []string{"one", "two", "three"} {
		if m := recv(t, r); m["d"] != want {
			t.Fatalf("queued message %v, want %s", m, want)
		}
	}
}

func TestQueueOverflow(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	sl, stok, _ := e.store.Create("203.0.113.1", false, "")
	s := e.dial()
	send(t, s, join(sl.ID, slots.Sender, stok))
	recv(t, s)
	for i := 0; i <= spec.P.Signalling.QueuePerSlot; i++ {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		_ = wsjson.Write(ctx, s, msg{"t": "msg", "d": "x"})
		cancel()
	}
	code, got := closeStatus(t, s)
	if code != ClosePolicy {
		t.Fatalf("close %d, want 1008", code)
	}
	if len(got) == 0 || got[len(got)-1]["code"] != "queue_full" {
		t.Fatalf("want err queue_full before close, got %v", got)
	}
}

func TestJoinRejections(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	sl, stok, _ := e.store.Create("203.0.113.1", false, "")
	bad := stok
	bad[0] ^= 0xff
	closed, ctok, _ := e.store.Create("203.0.113.2", false, "")
	e.store.Close(closed.ID, "test")
	cases := []struct {
		name  string
		first any
		code  websocket.StatusCode
		err   string
	}{
		{"bad token", join(sl.ID, slots.Sender, bad), ClosePolicy, "bad_token"},
		{"receiver before claim", join(sl.ID, slots.Receiver, stok), ClosePolicy, "bad_token"},
		{"unknown slot", join(slots.ID{9, 9, 9}, slots.Sender, stok), CloseNoSlot, "slot_not_found"},
		{"closed slot", join(closed.ID, slots.Sender, ctok), CloseNoSlot, "slot_expired"},
		{"proto too new", func() msg { m := join(sl.ID, slots.Sender, stok); m["proto"] = spec.P.Protocol.Version + 1; return m }(), CloseProto, "proto_unsupported"},
		{"proto too old", func() msg {
			m := join(sl.ID, slots.Sender, stok)
			m["proto"] = spec.P.Protocol.MinAcceptedVersion - 1
			return m
		}(), CloseProto, "proto_unsupported"},
		{"first message not join", msg{"t": "msg", "d": "x"}, ClosePolicy, "bad_message"},
		{"bad role", func() msg { m := join(sl.ID, slots.Sender, stok); m["role"] = "x"; return m }(), ClosePolicy, "bad_message"},
		{"bad base64", msg{"t": "join", "slot": "!!", "role": "s", "tok": "!!", "proto": 1, "build": "t"}, ClosePolicy, "bad_message"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			defer testutil.Recover(t)
			c := e.dial()
			send(t, c, tc.first)
			code, got := closeStatus(t, c)
			if code != tc.code {
				t.Fatalf("close %d, want %d", code, tc.code)
			}
			if len(got) != 1 || got[0]["t"] != "err" || got[0]["code"] != tc.err {
				t.Fatalf("messages %v, want one err %s", got, tc.err)
			}
		})
	}
}

func TestMalformedJSON(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	c := e.dial()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	_ = c.Write(ctx, websocket.MessageText, []byte("{not json"))
	if code, _ := closeStatus(t, c); code != ClosePolicy {
		t.Fatalf("close %d", code)
	}
}

func TestRoleTaken(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	sl, stok, _ := e.store.Create("203.0.113.1", false, "")
	a := e.dial()
	send(t, a, join(sl.ID, slots.Sender, stok))
	recv(t, a)
	b := e.dial()
	send(t, b, join(sl.ID, slots.Sender, stok))
	if code, _ := closeStatus(t, b); code != CloseRoleTaken {
		t.Fatalf("close %d, want 4009", code)
	}
}

func TestTooLarge(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	s, _, _ := e.pair()
	big := strings.Repeat("A", spec.P.Signalling.MaxMessageBytes+1)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	_ = wsjson.Write(ctx, s, msg{"t": "msg", "d": big})
	if code, _ := closeStatus(t, s); code != CloseTooBig {
		t.Fatalf("close %d, want 1009", code)
	}
}

func TestAppPing(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	s, _, _ := e.pair()
	send(t, s, msg{"t": "ping"})
	if m := recv(t, s); m["t"] != "pong" {
		t.Fatalf("got %v", m)
	}
}

func TestRejoinWithResumeToken(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	sl, stok, _ := e.store.Create("203.0.113.1", false, "")
	rtok, _ := e.store.Claim(sl.ID)
	s := e.dial()
	send(t, s, join(sl.ID, slots.Sender, stok))
	resume := recv(t, s)["resume"].(string)
	r := e.dial()
	send(t, r, join(sl.ID, slots.Receiver, rtok))
	recv(t, r)
	recv(t, s) // peer present

	_ = s.Close(websocket.StatusGoingAway, "network change")
	if m := recv(t, r); m["t"] != "peer" || m["state"] != "gone" {
		t.Fatalf("receiver notice %v", m)
	}
	s2 := e.dial()
	send(t, s2, msg{"t": "rejoin", "resume": resume, "proto": spec.P.Protocol.Version, "build": "test"})
	m := recv(t, s2)
	if m["t"] != "joined" || m["peer"] != true || m["resume"] == resume {
		t.Fatalf("rejoin %v (resume token must be fresh)", m)
	}
	if m := recv(t, r); m["state"] != "present" {
		t.Fatalf("receiver notice %v", m)
	}
	send(t, s2, msg{"t": "msg", "d": "after-rejoin"})
	if m := recv(t, r); m["d"] != "after-rejoin" {
		t.Fatalf("forward after rejoin: %v", m)
	}

	// A used token is single-use.
	s3 := e.dial()
	send(t, s3, msg{"t": "rejoin", "resume": resume, "proto": spec.P.Protocol.Version, "build": "test"})
	if code, _ := closeStatus(t, s3); code != ClosePolicy {
		t.Fatalf("reused token: close %d", code)
	}
}

func TestRejoinExpires(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	sl, stok, _ := e.store.Create("203.0.113.3", false, "")
	c := e.dial()
	send(t, c, join(sl.ID, slots.Sender, stok))
	resume := recv(t, c)["resume"].(string)
	_ = c.Close(websocket.StatusGoingAway, "")
	time.Sleep(50 * time.Millisecond)
	e.clock.Advance(time.Duration(spec.P.Signalling.ResumeTokenTtlMs)*time.Millisecond + time.Second)
	c2 := e.dial()
	send(t, c2, msg{"t": "rejoin", "resume": resume, "proto": spec.P.Protocol.Version, "build": "test"})
	code, got := closeStatus(t, c2)
	if code != ClosePolicy || len(got) != 1 || got[0]["code"] != "bad_token" {
		t.Fatalf("expired rejoin: close %d msgs %v", code, got)
	}
}

func TestPongTimeoutDropsPeer(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	e.hub.pingEvery = 50 * time.Millisecond
	e.hub.pongTimeout = 50 * time.Millisecond
	sl, stok, _ := e.store.Create("203.0.113.1", false, "")
	rtok, _ := e.store.Claim(sl.ID)
	silent := e.dial() // never reads after join, so never answers pings
	send(t, silent, join(sl.ID, slots.Sender, stok))
	recv(t, silent)
	r := e.dial()
	send(t, r, join(sl.ID, slots.Receiver, rtok))
	recv(t, r)
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if m := recv(t, r); m["t"] == "peer" && m["state"] == "gone" {
			return
		}
	}
	t.Fatal("silent peer not dropped")
}

func TestActiveNeedsBoth(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	s, r, id := e.pair()
	send(t, s, msg{"t": "active"})
	send(t, s, msg{"t": "ping"})
	recv(t, s)
	if sl, _ := e.store.Get(id); sl.State != slots.Paired {
		t.Fatalf("after one active: %s", sl.State)
	}
	send(t, r, msg{"t": "active"})
	send(t, r, msg{"t": "ping"})
	recv(t, r)
	if sl, _ := e.store.Get(id); sl.State != slots.Active {
		t.Fatalf("after both active: %s", sl.State)
	}
}

func TestByeFromBothClosesSlot(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	s, r, id := e.pair()
	send(t, s, msg{"t": "bye", "reason": "done"})
	send(t, r, msg{"t": "bye", "reason": "done"})
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := e.store.Get(id); errors.Is(err, slots.ErrExpired) {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("slot not closed after both bye")
}

func TestDrain(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	s, r, _ := e.pair()
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	go e.hub.Drain(ctx)
	time.Sleep(20 * time.Millisecond)
	sl, stok, _ := e.store.Create("203.0.113.9", false, "")
	late := e.dial()
	send(t, late, join(sl.ID, slots.Sender, stok))
	if code, _ := closeStatus(t, late); code != CloseRestart {
		t.Fatalf("join during drain: close %d, want 1012", code)
	}
	for _, c := range []*websocket.Conn{s, r} {
		if code, _ := closeStatus(t, c); code != CloseRestart {
			t.Fatalf("existing conn: close %d, want 1012", code)
		}
	}
}
