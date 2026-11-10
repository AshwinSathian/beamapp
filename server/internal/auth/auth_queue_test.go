package auth

import (
	"context"
	"errors"
	"testing"

	"beamapp/server/internal/clock"
	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

// holdOne parks a verification for ip and returns a release func once it is running.
func holdOne(th *LoginThrottle, ip string) (release func()) {
	hold, rel := make(chan struct{}), make(chan struct{})
	go th.AttemptCtx(context.Background(), ip, func() bool { close(hold); <-rel; return true })
	<-hold
	return func() { close(rel) }
}

func TestAttemptCtxOnePerIPAndWaiterCap(t *testing.T) {
	th := NewLoginThrottle(clock.NewFake(testutil.T0))
	release := holdOne(th, "192.0.2.1")
	defer release()
	if _, _, err := th.AttemptCtx(context.Background(), "192.0.2.1", func() bool { return true }); !errors.Is(err, ErrThrottled) {
		t.Fatalf("second attempt from same ip: %v, want ErrThrottled", err)
	}
	// fill the remaining waiter slots with queued attempts, then one more must be refused at once.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	for i := 1; i < maxLoginWaiters; i++ {
		ip := "192.0.2." + string(rune('1'+i))
		go th.AttemptCtx(ctx, ip, func() bool { return true })
	}
	for {
		th.mu.Lock()
		n := len(th.inflight)
		th.mu.Unlock()
		if n == maxLoginWaiters {
			break
		}
	}
	if _, _, err := th.AttemptCtx(context.Background(), "198.51.100.1", func() bool { return true }); !errors.Is(err, ErrThrottled) {
		t.Fatalf("over waiter cap: %v, want ErrThrottled", err)
	}
}

func TestAttemptCtxCountsFailuresPerIPv6Net48(t *testing.T) {
	th := NewLoginThrottle(clock.NewFake(testutil.T0))
	for i := 0; i < spec.P.Rate.LoginFailuresPer15MinPerIP; i++ {
		ip := "2001:db8:1:" + string(rune('a'+i)) + "::/64" // distinct /64s, one /48
		if _, _, err := th.AttemptCtx(context.Background(), ip, func() bool { return false }); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := th.AttemptCtx(context.Background(), "2001:db8:1:ff::/64", func() bool { return true }); !errors.Is(err, ErrThrottled) {
		t.Fatalf("new /64 in a failing /48: %v, want ErrThrottled", err)
	}
	if _, _, err := th.AttemptCtx(context.Background(), "2001:db8:2::/64", func() bool { return true }); err != nil {
		t.Fatalf("other /48: %v", err)
	}
}
