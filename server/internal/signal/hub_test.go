package signal

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"log/slog"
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
	rtok, _ := e.store.Claim(sl.ID)
	c := e.dial()
	send(t, c, join(sl.ID, slots.Sender, stok))
	resume := recv(t, c)["resume"].(string)
	r := e.dial()
	send(t, r, join(sl.ID, slots.Receiver, rtok))
	recv(t, r)
	recv(t, c) // peer present
	_ = c.Close(websocket.StatusGoingAway, "")
	// The receiver's "gone" notice proves the hub saw the disconnect, so the TTL clock is running.
	if m := recv(t, r); m["t"] != "peer" || m["state"] != "gone" {
		t.Fatalf("receiver notice %v", m)
	}
	e.clock.Advance(time.Duration(spec.P.Signalling.ResumeTokenTtlMs)*time.Millisecond + time.Second)
	c2 := e.dial()
	send(t, c2, msg{"t": "rejoin", "resume": resume, "proto": spec.P.Protocol.Version, "build": "test"})
	code, got := closeStatus(t, c2)
	if code != ClosePolicy || len(got) != 1 || got[0]["code"] != "bad_token" {
		t.Fatalf("expired rejoin: close %d msgs %v", code, got)
	}
}

func TestRejoinReplacesStaleSocket(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	sl, stok, _ := e.store.Create("203.0.113.4", false, "")
	rtok, _ := e.store.Claim(sl.ID)
	old := e.dial()
	send(t, old, join(sl.ID, slots.Sender, stok))
	resume := recv(t, old)["resume"].(string)
	r := e.dial()
	send(t, r, join(sl.ID, slots.Receiver, rtok))
	recv(t, r)
	recv(t, old) // peer present
	// The old socket is still attached (its network died silently); the client rejoins on a new one.
	fresh := e.dial()
	send(t, fresh, msg{"t": "rejoin", "resume": resume, "proto": spec.P.Protocol.Version, "build": "test"})
	if m := recv(t, fresh); m["t"] != "joined" || m["peer"] != true {
		t.Fatalf("rejoin over stale socket: %v", m)
	}
	if code, _ := closeStatus(t, old); code != websocket.StatusNormalClosure {
		t.Fatalf("stale socket closed %d, want 1000", code)
	}
	send(t, fresh, msg{"t": "msg", "d": "via-fresh"})
	if m := recv(t, r); m["t"] != "msg" || m["d"] != "via-fresh" {
		t.Fatalf("receiver must get the forwarded message with no peer notice first, got %v", m)
	}
}

func TestDPayloadLimit(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	s, r, _ := e.pair()
	send(t, s, msg{"t": "msg", "d": strings.Repeat("A", 12*1024)})
	if m := recv(t, r); m["t"] != "msg" {
		t.Fatalf("12 KiB d must be forwarded, got %v", m)
	}
	send(t, s, msg{"t": "msg", "d": strings.Repeat("A", 13*1024)})
	code, got := closeStatus(t, s)
	if code != ClosePolicy || len(got) == 0 || got[len(got)-1]["code"] != "too_large" {
		t.Fatalf("13 KiB d: close %d msgs %v, want err too_large and 1008", code, got)
	}
}

func TestJoinRateLimit(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	sl, stok, _ := e.store.Create("203.0.113.5", false, "")
	bad := stok
	bad[0] ^= 0xff
	for i := 0; i < spec.P.Rate.ClaimJoinPerMinPerIP; i++ {
		c := e.dial()
		send(t, c, join(sl.ID, slots.Sender, bad))
		if code, _ := closeStatus(t, c); code != ClosePolicy {
			t.Fatalf("attempt %d: close %d, want 1008 bad_token", i, code)
		}
	}
	c := e.dial()
	send(t, c, join(sl.ID, slots.Sender, stok))
	code, got := closeStatus(t, c)
	if code != CloseRateLimit || len(got) != 1 || got[0]["code"] != "rate_limited" {
		t.Fatalf("over the limit: close %d msgs %v, want err rate_limited and 4008", code, got)
	}
}

func TestLogsCarryNoSecrets(t *testing.T) {
	defer testutil.Recover(t)
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(prev) })

	e := newEnv(t)
	sl, stok, _ := e.store.Create("203.0.113.6", false, "")
	rtok, _ := e.store.Claim(sl.ID)
	s := e.dial()
	send(t, s, join(sl.ID, slots.Sender, stok))
	resume := recv(t, s)["resume"].(string)
	r := e.dial()
	send(t, r, join(sl.ID, slots.Receiver, rtok))
	recv(t, r)
	recv(t, s)
	const payload = "SECRETPAYLOADxyz"
	send(t, s, msg{"t": "msg", "d": payload})
	recv(t, r)
	bad := e.dial()
	send(t, bad, join(sl.ID, slots.Receiver, stok)) // wrong token for the role: logged as a failure
	closeStatus(t, bad)
	_ = s.Close(websocket.StatusGoingAway, "")
	recv(t, r)

	logs := buf.String()
	for name, secret := range map[string]string{
		"sender token": b64(stok[:]), "receiver token": b64(rtok[:]), "resume token": resume,
		"payload": payload, "full slot id": b64(sl.ID[:]), "loopback ip": "127.0.0.1", "test ip": "203.0.113.6",
	} {
		if strings.Contains(logs, secret) {
			t.Errorf("logs contain the %s", name)
		}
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
	testutil.Eventually(t, 2*time.Second, "slot closed after both bye", func() bool {
		_, err := e.store.Get(id)
		return errors.Is(err, slots.ErrExpired)
	})
}

// drain runs Drain in the background and returns a channel closed when it returns, so no test leaks it.
func drain(t *testing.T, h *Hub, ctx context.Context) <-chan struct{} {
	t.Helper()
	done := make(chan struct{})
	go func() { defer close(done); h.Drain(ctx) }()
	t.Cleanup(func() {
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("Drain did not return")
		}
	})
	testutil.Eventually(t, time.Second, "draining flag", h.draining.Load)
	return done
}

func TestDrainClosesRemainingAtDeadline(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	s, r, _ := e.pair()
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	done := drain(t, e.hub, ctx)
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
	<-done
}

func TestDrainReturnsEarlyWhenIdle(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	s, r, _ := e.pair()
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	done := drain(t, e.hub, ctx)
	_ = s.Close(websocket.StatusNormalClosure, "")
	_ = r.Close(websocket.StatusNormalClosure, "")
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("Drain kept waiting with no connections left")
	}
	if ctx.Err() != nil {
		t.Fatal("Drain returned only because the context ended")
	}
}
