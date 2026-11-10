package auth

import (
	"context"
	"errors"
	"testing"
	"time"

	"beamapp/server/internal/clock"
	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

func TestAttemptCtxGivesUpWhileQueued(t *testing.T) {
	th := NewLoginThrottle(clock.NewFake(testutil.T0))
	hold, release := make(chan struct{}), make(chan struct{})
	go th.Attempt("192.0.2.1", func() bool { close(hold); <-release; return true })
	<-hold
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	called := false
	_, _, err := th.AttemptCtx(ctx, "192.0.2.2", func() bool { called = true; return true })
	close(release)
	if !errors.Is(err, context.DeadlineExceeded) || called {
		t.Fatalf("err=%v called=%v", err, called)
	}
}

func TestAttemptCtxThrottledIPDoesNotQueue(t *testing.T) {
	th := NewLoginThrottle(clock.NewFake(testutil.T0))
	for i := 0; i < spec.P.Rate.LoginFailuresPer15MinPerIP; i++ {
		th.Failed("192.0.2.3")
	}
	hold, release := make(chan struct{}), make(chan struct{})
	go th.Attempt("192.0.2.1", func() bool { close(hold); <-release; return true })
	<-hold
	defer close(release)
	if _, _, err := th.AttemptCtx(context.Background(), "192.0.2.3", func() bool { return true }); !errors.Is(err, ErrThrottled) {
		t.Fatalf("err=%v", err)
	}
}
