package turn

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"beamapp/server/internal/clock"
	"beamapp/server/internal/slots"
	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

type failMinter struct {
	fakeMinter
	fail atomic.Bool
}

func (f *failMinter) Mint(ctx context.Context, ttl time.Duration) ([]ICEServer, string, error) {
	if f.fail.Load() {
		return nil, "", ErrUpstream
	}
	return f.fakeMinter.Mint(ctx, ttl)
}

// A failed mint must not consume the per-peer or daily budget.
func TestFailedMintRollsBack(t *testing.T) {
	defer testutil.Recover(t)
	fm := &failMinter{}
	s := NewService(fm, clock.NewFake(testutil.T0))
	ctx := context.Background()
	fm.fail.Store(true)
	for i := 0; i < 3*spec.P.Turn.MaxMintsPerPeerPerSlot; i++ {
		if _, err := s.ForSlot(ctx, id(1), slots.Sender); !errors.Is(err, ErrUpstream) {
			t.Fatalf("want ErrUpstream, got %v", err)
		}
	}
	fm.fail.Store(false)
	for i := 0; i < spec.P.Turn.MaxMintsPerPeerPerSlot; i++ {
		if _, err := s.ForSlot(ctx, id(1), slots.Sender); err != nil {
			t.Fatalf("mint %d after failures: %v", i, err)
		}
	}
	if s.daily != spec.P.Turn.MaxMintsPerPeerPerSlot {
		t.Fatalf("daily %d leaked failed mints", s.daily)
	}
}

// Concurrent requests must not overshoot either cap.
func TestConcurrentCapReservation(t *testing.T) {
	defer testutil.Recover(t)
	fm := &fakeMinter{}
	s := NewService(fm, clock.NewFake(testutil.T0))
	var ok atomic.Int64
	var wg sync.WaitGroup
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.ForSlot(context.Background(), id(1), slots.Sender); err == nil {
				ok.Add(1)
			}
		}()
	}
	wg.Wait()
	if int(ok.Load()) != spec.P.Turn.MaxMintsPerPeerPerSlot || fm.n != spec.P.Turn.MaxMintsPerPeerPerSlot {
		t.Fatalf("ok %d, upstream calls %d, cap %d", ok.Load(), fm.n, spec.P.Turn.MaxMintsPerPeerPerSlot)
	}

	fm2 := &fakeMinter{}
	s2 := NewService(fm2, clock.NewFake(testutil.T0))
	var ok2 atomic.Int64
	n := spec.P.Turn.DailyMintCap + 100
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			role := slots.Sender
			if i%2 == 1 {
				role = slots.Receiver
			}
			if _, err := s2.ForSlot(context.Background(), id(i/2), role); err == nil {
				ok2.Add(1)
			}
		}(i)
	}
	wg.Wait()
	if int(ok2.Load()) != spec.P.Turn.DailyMintCap || fm2.n != spec.P.Turn.DailyMintCap {
		t.Fatalf("daily: ok %d, upstream %d, cap %d", ok2.Load(), fm2.n, spec.P.Turn.DailyMintCap)
	}
}

type errClient struct{}

func (errClient) RoundTrip(r *http.Request) (*http.Response, error) {
	return nil, errors.New("dial failed for " + r.URL.String() + " " + r.Header.Get("Authorization"))
}

// Neither the API token nor the username may appear in any error.
func TestErrorsNeverLeakSecrets(t *testing.T) {
	defer testutil.Recover(t)
	const tok, user = "SECRET-TOKEN-xyz", "SECRET-USER-abc"
	check := func(err error) {
		t.Helper()
		if err == nil {
			t.Fatal("want error")
		}
		if m := err.Error(); strings.Contains(m, tok) || strings.Contains(m, user) {
			t.Fatalf("error leaks secret: %v", err)
		}
	}
	m := NewCloudflare("k", tok, &http.Client{Transport: errClient{}})
	_, _, err := m.Mint(context.Background(), time.Hour)
	check(err)
	check(m.Revoke(context.Background(), user))
	hc, _ := fake(t, 500, tok+user, false)
	_, _, err = NewCloudflare("k", tok, hc).Mint(context.Background(), time.Hour)
	check(err)
	check(NewCloudflare("k", tok, hc).Revoke(context.Background(), user))
}
