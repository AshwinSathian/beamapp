package slots

import (
	"errors"
	"fmt"
	"testing"

	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

// slot.perNet48Max: per-/64 keys inside one IPv6 /48 share an aggregate cap, so rotating /64s cannot take the
// whole slot.globalMax (ADR-0013). Closing a slot frees its place in the /48.
func TestPerNet48Limit(t *testing.T) {
	defer testutil.Recover(t)
	s, _ := newStore(t)
	var first ID
	for i := 0; i < spec.P.Slot.PerNet48Max; i++ {
		sl, _, err := s.Create(fmt.Sprintf("2001:db8:1:%x::/64", i))
		if err != nil {
			t.Fatalf("create %d: %v", i, err)
		}
		if i == 0 {
			first = sl.ID
		}
	}
	if _, _, err := s.Create("2001:db8:1:ffff::/64"); !errors.Is(err, ErrIPLimit) {
		t.Fatalf("over the /48 cap: got %v, want ErrIPLimit", err)
	}
	if _, _, err := s.Create("2001:db8:2:1::/64"); err != nil {
		t.Fatalf("another /48 must be unaffected: %v", err)
	}
	if _, _, err := s.Create("198.51.100.7"); err != nil {
		t.Fatalf("IPv4 must be unaffected: %v", err)
	}
	s.Close(first, "test")
	if _, _, err := s.Create("2001:db8:1:ffff::/64"); err != nil {
		t.Fatalf("closing a slot must free its /48 place: %v", err)
	}
}
