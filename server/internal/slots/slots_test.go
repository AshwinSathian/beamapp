package slots

import (
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"beamapp/server/internal/clock"
	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

func ms(n int64) time.Duration { return time.Duration(n) * time.Millisecond }

func newStore(t *testing.T) (*Store, *clock.Fake) {
	t.Helper()
	c := clock.NewFake(testutil.T0)
	return New(c, testutil.Rand(1)), c
}

func mustCreate(t *testing.T, s *Store) (Slot, Token) {
	t.Helper()
	sl, tok, err := s.Create("203.0.113.1", false, "")
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	return sl, tok
}

func state(t *testing.T, s *Store, id ID) State {
	t.Helper()
	sl, err := s.Get(id)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	return sl.State
}

func TestCreate(t *testing.T) {
	defer testutil.Recover(t)
	s, _ := newStore(t)
	a, ta := mustCreate(t, s)
	b, tb := mustCreate(t, s)
	if a.State != Created || !a.CreatedAt.Equal(testutil.T0) {
		t.Fatalf("new slot = %+v", a)
	}
	if a.ID == b.ID || ta == tb || a.ID == (ID{}) || ta == (Token{}) {
		t.Fatal("ids and tokens must be random and distinct")
	}
	g, _, err := s.Create("203.0.113.9", true, "inv1")
	if err != nil || !g.Guest || g.InviteID != "inv1" {
		t.Fatalf("guest slot = %+v, %v", g, err)
	}
}

func TestPerIPLimit(t *testing.T) {
	defer testutil.Recover(t)
	s, _ := newStore(t)
	var first ID
	for i := 0; i < spec.P.Slot.PerIPMax; i++ {
		sl, _, err := s.Create("198.51.100.7", false, "")
		if err != nil {
			t.Fatalf("create %d: %v", i, err)
		}
		if i == 0 {
			first = sl.ID
		}
	}
	if _, _, err := s.Create("198.51.100.7", false, ""); !errors.Is(err, ErrIPLimit) {
		t.Fatalf("over per-IP limit: got %v, want ErrIPLimit", err)
	}
	if _, _, err := s.Create("198.51.100.8", false, ""); err != nil {
		t.Fatalf("other IP must be unaffected: %v", err)
	}
	s.Close(first, "test")
	if _, _, err := s.Create("198.51.100.7", false, ""); err != nil {
		t.Fatalf("closing a slot must free its per-IP place: %v", err)
	}
}

func TestGlobalLimit(t *testing.T) {
	defer testutil.Recover(t)
	s, _ := newStore(t)
	for i := 0; i < spec.P.Slot.GlobalMax; i++ {
		ip := "10." + string(rune('0'+i/250%10)) + ".0." + itoa(i%250)
		if _, _, err := s.Create(ip, false, ""); err != nil {
			t.Fatalf("create %d: %v", i, err)
		}
	}
	if _, _, err := s.Create("192.0.2.200", false, ""); !errors.Is(err, ErrLimit) {
		t.Fatalf("got %v, want ErrLimit", err)
	}
}

func itoa(i int) string {
	if i == 0 {
		return "0"
	}
	var b []byte
	for ; i > 0; i /= 10 {
		b = append([]byte{byte('0' + i%10)}, b...)
	}
	return string(b)
}

// Every legal transition in server.md section 1.
func TestLegalTransitions(t *testing.T) {
	defer testutil.Recover(t)
	cases := []struct {
		name  string
		steps func(s *Store, id ID) error
		want  State
	}{
		{"create", func(*Store, ID) error { return nil }, Created},
		{"sender joins", func(s *Store, id ID) error { return s.SenderJoined(id) }, Waiting},
		{"claim from created", func(s *Store, id ID) error { _, err := s.Claim(id); return err }, Paired},
		{"claim from waiting", func(s *Store, id ID) error {
			if err := s.SenderJoined(id); err != nil {
				return err
			}
			_, err := s.Claim(id)
			return err
		}, Paired},
		{"sender joins after claim is a no-op", func(s *Store, id ID) error {
			if _, err := s.Claim(id); err != nil {
				return err
			}
			return s.SenderJoined(id)
		}, Paired},
		{"active", func(s *Store, id ID) error {
			if _, err := s.Claim(id); err != nil {
				return err
			}
			return s.MarkActive(id)
		}, Active},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			defer testutil.Recover(t)
			s, _ := newStore(t)
			sl, _ := mustCreate(t, s)
			if err := tc.steps(s, sl.ID); err != nil {
				t.Fatalf("steps: %v", err)
			}
			if got := state(t, s, sl.ID); got != tc.want {
				t.Fatalf("state = %s, want %s", got, tc.want)
			}
		})
	}
}

func TestIllegalTransitions(t *testing.T) {
	defer testutil.Recover(t)
	s, _ := newStore(t)

	created, _ := mustCreate(t, s)
	if err := s.MarkActive(created.ID); !errors.Is(err, ErrBadState) {
		t.Fatalf("MarkActive from created: %v", err)
	}
	if got := state(t, s, created.ID); got != Created {
		t.Fatalf("illegal transition changed state to %s", got)
	}

	waiting, _ := mustCreate(t, s)
	_ = s.SenderJoined(waiting.ID)
	if err := s.MarkActive(waiting.ID); !errors.Is(err, ErrBadState) {
		t.Fatalf("MarkActive from waiting: %v", err)
	}

	paired, _ := mustCreate(t, s)
	if _, err := s.Claim(paired.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Claim(paired.ID); !errors.Is(err, ErrAlreadyClaimed) {
		t.Fatalf("second claim: %v", err)
	}
	if err := s.MarkActive(paired.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Claim(paired.ID); !errors.Is(err, ErrAlreadyClaimed) {
		t.Fatalf("claim when active: %v", err)
	}
	if err := s.MarkActive(paired.ID); !errors.Is(err, ErrBadState) {
		t.Fatalf("MarkActive twice: %v", err)
	}

	closed, _ := mustCreate(t, s)
	s.Close(closed.ID, "test")
	if _, err := s.Claim(closed.ID); !errors.Is(err, ErrExpired) {
		t.Fatalf("claim closed: %v", err)
	}
	if err := s.SenderJoined(closed.ID); !errors.Is(err, ErrExpired) {
		t.Fatalf("join closed: %v", err)
	}
	if err := s.MarkActive(closed.ID); !errors.Is(err, ErrExpired) {
		t.Fatalf("activate closed: %v", err)
	}

	if _, err := s.Claim(ID{1, 2, 3}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("claim unknown: %v", err)
	}
}

func TestClaimRaceExactlyOneWins(t *testing.T) {
	defer testutil.Recover(t)
	s, _ := newStore(t)
	sl, _ := mustCreate(t, s)
	var wins, lost atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 64; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { _ = recover() }()
			_, err := s.Claim(sl.ID)
			switch {
			case err == nil:
				wins.Add(1)
			case errors.Is(err, ErrAlreadyClaimed):
				lost.Add(1)
			}
		}()
	}
	wg.Wait()
	if wins.Load() != 1 || lost.Load() != 63 {
		t.Fatalf("wins=%d lost=%d, want 1 and 63", wins.Load(), lost.Load())
	}
}

func TestAuthenticate(t *testing.T) {
	defer testutil.Recover(t)
	s, _ := newStore(t)
	sl, stok := mustCreate(t, s)

	if _, err := s.Authenticate(sl.ID, Sender, stok); err != nil {
		t.Fatalf("sender token: %v", err)
	}
	if _, err := s.Authenticate(sl.ID, Receiver, stok); !errors.Is(err, ErrBadToken) {
		t.Fatalf("receiver role before claim: %v", err)
	}
	bad := stok
	bad[15] ^= 1
	if _, err := s.Authenticate(sl.ID, Sender, bad); !errors.Is(err, ErrBadToken) {
		t.Fatalf("flipped bit: %v", err)
	}
	rtok, err := s.Claim(sl.ID)
	if err != nil {
		t.Fatal(err)
	}
	if rtok == stok {
		t.Fatal("receiver token must differ from sender token")
	}
	if _, err := s.Authenticate(sl.ID, Receiver, rtok); err != nil {
		t.Fatalf("receiver token: %v", err)
	}
	if _, err := s.Authenticate(sl.ID, Sender, rtok); !errors.Is(err, ErrBadToken) {
		t.Fatalf("receiver token used as sender: %v", err)
	}
	s.Close(sl.ID, "test")
	if _, err := s.Authenticate(sl.ID, Sender, stok); !errors.Is(err, ErrExpired) {
		t.Fatalf("closed slot: %v", err)
	}
}

func TestTTLs(t *testing.T) {
	defer testutil.Recover(t)
	cases := []struct {
		name    string
		prepare func(s *Store, id ID)
		ok      time.Duration // still open after this long
		dead    time.Duration // closed after this long
	}{
		{"created", func(*Store, ID) {}, ms(spec.P.Slot.CreatedTtlMs) - time.Second, ms(spec.P.Slot.CreatedTtlMs) + time.Second},
		{"waiting", func(s *Store, id ID) { _ = s.SenderJoined(id) }, ms(spec.P.Slot.WaitingTtlMs) - time.Second, ms(spec.P.Slot.WaitingTtlMs) + time.Second},
		{"paired idle", func(s *Store, id ID) { _, _ = s.Claim(id) }, ms(spec.P.Slot.PairedIdleMs) - time.Second, ms(spec.P.Slot.PairedIdleMs) + time.Second},
		{"active hard cap", func(s *Store, id ID) { _, _ = s.Claim(id); _ = s.MarkActive(id) }, ms(spec.P.Slot.HardCapMs) - time.Second, ms(spec.P.Slot.HardCapMs) + time.Second},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			defer testutil.Recover(t)
			s, c := newStore(t)
			sl, _ := mustCreate(t, s)
			tc.prepare(s, sl.ID)
			c.Advance(tc.ok)
			if closed := s.Sweep(); len(closed) != 0 {
				t.Fatalf("closed too early: %v", closed)
			}
			c.Set(testutil.T0.Add(tc.dead))
			closed := s.Sweep()
			if len(closed) != 1 || closed[0] != sl.ID {
				t.Fatalf("Sweep = %v, want [%x]", closed, sl.ID)
			}
			if _, err := s.Get(sl.ID); !errors.Is(err, ErrExpired) {
				t.Fatalf("Get after TTL: %v", err)
			}
		})
	}
}

func TestTouchResetsPairedIdle(t *testing.T) {
	defer testutil.Recover(t)
	s, c := newStore(t)
	sl, _ := mustCreate(t, s)
	_, _ = s.Claim(sl.ID)
	idle := ms(spec.P.Slot.PairedIdleMs)
	// Touch past every creation-based TTL, so an implementation that keeps a created/waiting deadline
	// (instead of the paired-idle timer) fails here.
	limit := ms(max(spec.P.Slot.CreatedTtlMs, spec.P.Slot.WaitingTtlMs)) + idle
	for elapsed := time.Duration(0); elapsed <= limit; elapsed += idle - time.Second {
		c.Advance(idle - time.Second)
		s.Touch(sl.ID)
		if len(s.Sweep()) != 0 {
			t.Fatalf("closed despite Touch after %v", elapsed)
		}
	}
	c.Advance(idle + time.Second)
	if len(s.Sweep()) != 1 {
		t.Fatal("not closed after idle without Touch")
	}
}

func TestExpiredBeforeSweepIsExpired(t *testing.T) {
	defer testutil.Recover(t)
	s, c := newStore(t)
	sl, _ := mustCreate(t, s)
	c.Advance(ms(spec.P.Slot.CreatedTtlMs) + time.Second)
	if _, err := s.Claim(sl.ID); !errors.Is(err, ErrExpired) {
		t.Fatalf("claim past TTL without Sweep: %v", err)
	}
}

func TestTombstone(t *testing.T) {
	defer testutil.Recover(t)
	s, c := newStore(t)
	sl, _ := mustCreate(t, s)
	s.Close(sl.ID, "done")
	if _, err := s.Get(sl.ID); !errors.Is(err, ErrExpired) {
		t.Fatalf("during tombstone: %v (want ErrExpired, i.e. HTTP 410)", err)
	}
	c.Advance(TombstoneFor + time.Second)
	s.Sweep()
	if _, err := s.Get(sl.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("after tombstone: %v (want ErrNotFound, i.e. HTTP 404)", err)
	}
}

func TestOnCloseFiresOnce(t *testing.T) {
	defer testutil.Recover(t)
	s, c := newStore(t)
	var got []string
	s.OnClose(func(id ID, reason string) { got = append(got, reason) })
	a, _ := mustCreate(t, s)
	s.Close(a.ID, "done")
	s.Close(a.ID, "again")
	mustCreate(t, s)
	c.Advance(ms(spec.P.Slot.CreatedTtlMs) + time.Second)
	s.Sweep()
	s.Sweep()
	if len(got) != 2 || got[0] != "done" || got[1] != "ttl" {
		t.Fatalf("hooks = %v, want [done ttl]", got)
	}
}

func TestCloseReasons(t *testing.T) {
	defer testutil.Recover(t)
	s, c := newStore(t)
	got := map[ID]string{}
	s.OnClose(func(id ID, reason string) { got[id] = reason })
	waiting, _ := mustCreate(t, s)
	_ = s.SenderJoined(waiting.ID)
	active, _ := mustCreate(t, s)
	_, _ = s.Claim(active.ID)
	_ = s.MarkActive(active.ID)
	c.Advance(ms(spec.P.Slot.HardCapMs) + time.Second)
	s.Sweep()
	if got[waiting.ID] != "ttl" {
		t.Errorf("waiting slot reason %q, want ttl", got[waiting.ID])
	}
	if got[active.ID] != "hard_cap" {
		t.Errorf("active slot reason %q, want hard_cap", got[active.ID])
	}
}
