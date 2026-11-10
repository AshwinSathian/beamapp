package turn

import (
	"context"
	"errors"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"beamapp/server/internal/clock"
	"beamapp/server/internal/slots"
	"beamapp/server/internal/testutil"
)

type blockMinter struct {
	fakeMinter
	started, release chan struct{}
}

func (b *blockMinter) Mint(ctx context.Context, ttl time.Duration) ([]ICEServer, string, error) {
	b.started <- struct{}{}
	<-b.release
	return b.fakeMinter.Mint(ctx, ttl)
}

// A mint in flight when the slot closes is revoked by itself; counters stay sane.
func TestRevokeSlotDuringMint(t *testing.T) {
	defer testutil.Recover(t)
	bm := &blockMinter{started: make(chan struct{}), release: make(chan struct{})}
	s := NewService(bm, clock.NewFake(testutil.T0))
	ctx := context.Background()
	res := make(chan error, 1)
	go func() { _, err := s.ForSlot(ctx, id(1), slots.Sender); res <- err }()
	<-bm.started
	s.RevokeSlot(ctx, id(1))
	if _, err := s.ForSlot(ctx, id(1), slots.Receiver); !errors.Is(err, ErrDisabled) {
		t.Fatalf("request after close: %v", err)
	}
	close(bm.release)
	if err := <-res; !errors.Is(err, ErrDisabled) {
		t.Fatalf("in-flight mint: %v", err)
	}
	bm.mu.Lock()
	defer bm.mu.Unlock()
	if len(bm.revoked) != 1 || bm.revoked[0] != "u1" {
		t.Fatalf("revoked %v, want [u1]", bm.revoked)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.slotsState) != 0 || len(s.perPeer) != 0 {
		t.Fatalf("state leaked: %v %v", s.slotsState, s.perPeer)
	}
}

// SetKillSwitch(false) must not clear the daily-cap switch.
func TestKillSwitchOffKeepsDailyCap(t *testing.T) {
	defer testutil.Recover(t)
	s := NewService(&fakeMinter{}, clock.NewFake(testutil.T0))
	s.mu.Lock()
	s.capUntil = testutil.T0.Add(time.Hour)
	s.mu.Unlock()
	s.SetKillSwitch(false)
	if _, err := s.ForSlot(context.Background(), id(1), slots.Sender); !errors.Is(err, ErrDisabled) {
		t.Fatalf("want ErrDisabled, got %v", err)
	}
}

// A backward clock jump must not reset the daily count.
func TestBackwardClockKeepsDaily(t *testing.T) {
	defer testutil.Recover(t)
	c := clock.NewFake(testutil.T0)
	s := NewService(&fakeMinter{}, c)
	_, _ = s.ForSlot(context.Background(), id(1), slots.Sender)
	c.Set(testutil.T0.Add(-48 * time.Hour))
	_, _ = s.ForSlot(context.Background(), id(2), slots.Sender)
	if s.daily != 2 {
		t.Fatalf("daily %d, want 2", s.daily)
	}
}

type redirectTransport struct{ n atomic.Int32 }

func (r *redirectTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	r.n.Add(1)
	h := http.Header{"Location": {"http://rtc.live.cloudflare.com/elsewhere"}}
	return &http.Response{StatusCode: 307, Header: h, Body: http.NoBody, Request: req}, nil
}

// Redirects are never followed: the token must not leave the API URL.
func TestNoRedirectFollow(t *testing.T) {
	defer testutil.Recover(t)
	rt := &redirectTransport{}
	_, _, err := NewCloudflare("k", "tok", &http.Client{Transport: rt}).Mint(context.Background(), time.Hour)
	if !errors.Is(err, ErrUpstream) {
		t.Fatalf("want ErrUpstream, got %v", err)
	}
	if rt.n.Load() != 1 {
		t.Fatalf("requests %d, want 1", rt.n.Load())
	}
}

func TestAmbiguousUsername(t *testing.T) {
	defer testutil.Recover(t)
	body := `{"iceServers":[{"urls":["turn:a:3478"],"username":"u1","credential":"c"},{"urls":["turn:b:3478"],"username":"u2","credential":"c"}]}`
	hc, _ := fake(t, 201, body, false)
	if _, _, err := NewCloudflare("k", "tok", hc).Mint(context.Background(), time.Hour); !errors.Is(err, ErrUpstream) {
		t.Fatalf("want ErrUpstream, got %v", err)
	}
}
