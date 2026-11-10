package auth

import (
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"beamapp/server/internal/clock"
	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

func TestAttemptConcurrentAdmitsNoMoreThanLimit(t *testing.T) {
	th := NewLoginThrottle(clock.NewFake(testutil.T0))
	var running, maxRunning, calls int32
	var wg sync.WaitGroup
	for i := 0; i < 100; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _, _ = th.Attempt("198.51.100.9", func() bool {
				n := atomic.AddInt32(&running, 1)
				if n > atomic.LoadInt32(&maxRunning) {
					atomic.StoreInt32(&maxRunning, n)
				}
				atomic.AddInt32(&calls, 1)
				time.Sleep(time.Millisecond)
				atomic.AddInt32(&running, -1)
				return false
			})
		}()
	}
	wg.Wait()
	if int(calls) != spec.P.Rate.LoginFailuresPer15MinPerIP || maxRunning != 1 {
		t.Fatalf("verifications=%d (limit %d) concurrent=%d", calls, spec.P.Rate.LoginFailuresPer15MinPerIP, maxRunning)
	}
}

func TestAttemptSuccessNotCounted(t *testing.T) {
	th := NewLoginThrottle(clock.NewFake(testutil.T0))
	for i := 0; i < 3*spec.P.Rate.LoginFailuresPer15MinPerIP; i++ {
		if ok, _, err := th.Attempt("192.0.2.1", func() bool { return true }); !ok || err != nil {
			t.Fatal(ok, err)
		}
	}
}

func TestThrottleMapBounded(t *testing.T) {
	c := clock.NewFake(testutil.T0)
	th := NewLoginThrottle(c)
	for i := 0; i < 5000; i++ {
		th.Failed(fmt.Sprintf("ip%d", i))
	}
	c.Advance(16 * time.Minute)
	_, _ = th.Before("x")
	if len(th.fails) > 1 {
		t.Fatalf("stale ips kept: %d", len(th.fails))
	}
}

func TestVerifyPassphraseRejectsHostileParams(t *testing.T) {
	salt := b64.EncodeToString(make([]byte, saltLen))
	key := b64.EncodeToString(make([]byte, keyLen))
	m := spec.P.Auth.Argon2MemoryKiB
	for _, phc := range []string{
		fmt.Sprintf("$argon2id$v=19$m=%d,t=1,p=1$%s$%s", 4*m+1, salt, key),
		fmt.Sprintf("$argon2id$v=19$m=8,t=11,p=1$%s$%s", salt, key),
		fmt.Sprintf("$argon2id$v=19$m=8,t=1,p=5$%s$%s", salt, key),
		fmt.Sprintf("$argon2id$v=19$m=8,t=1,p=1$%s$%s", salt, b64.EncodeToString(make([]byte, 16))),
		fmt.Sprintf("$argon2id$v=19$m=8,t=1,p=1$%s$%s", b64.EncodeToString(make([]byte, 8)), key),
	} {
		if _, err := VerifyPassphrase(phc, "x"); err != ErrBadHash {
			t.Errorf("%s: %v", phc, err)
		}
	}
}

func TestInvitesPruned(t *testing.T) {
	c := clock.NewFake(testutil.T0)
	i := NewInvites(c)
	i.Create("old")
	c.Advance(2*time.Duration(spec.P.Auth.InviteTTLMs)*time.Millisecond + time.Second)
	i.Create("new")
	if len(i.List()) != 1 || len(i.byHash) != 1 {
		t.Fatalf("%d %d", len(i.List()), len(i.byHash))
	}
}
