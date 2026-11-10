package clock

import (
	"testing"
	"time"
)

func TestFakeAdvance(t *testing.T) {
	t0 := time.Date(2026, 11, 10, 12, 0, 0, 0, time.UTC)
	f := NewFake(t0)
	f.Advance(90 * time.Second)
	if got := f.Now(); !got.Equal(t0.Add(90 * time.Second)) {
		t.Fatalf("Now = %v", got)
	}
	f.Set(t0)
	if !f.Now().Equal(t0) {
		t.Fatal("Set did not apply")
	}
	var _ Clock = Real{}
	var _ Clock = f
}
