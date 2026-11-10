package slots

import (
	"errors"
	"testing"

	"beamapp/server/internal/clock"
	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

func TestCanCreateMirrorsCreate(t *testing.T) {
	s := New(clock.NewFake(testutil.T0), testutil.Rand(9))
	for i := 0; i < spec.P.Slot.PerIPMax; i++ {
		if err := s.CanCreate("a"); err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.Create("a", false, ""); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.CanCreate("a"); !errors.Is(err, ErrIPLimit) {
		t.Fatalf("err=%v", err)
	}
	if err := s.CanCreate("b"); err != nil {
		t.Fatal(err)
	}
}
