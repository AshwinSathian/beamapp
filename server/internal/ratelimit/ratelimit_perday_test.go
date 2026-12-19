package ratelimit

import (
	"testing"
	"time"

	"beamapp/server/internal/clock"
	"beamapp/server/internal/testutil"
)

// Daily backs rate.turnPerDayPerIp (ADR-0013): n per key per UTC day, no refill inside the day, an IPv6 /48
// capped as a whole, and a refund for work that was refused further on.
func TestDaily(t *testing.T) {
	defer testutil.Recover(t)
	c := clock.NewFake(time.Date(2026, 12, 19, 1, 0, 0, 0, time.UTC))
	d := NewDaily(4).WithClock(c)
	for i := 0; i < 4; i++ {
		if !d.Allow("198.51.100.7") {
			t.Fatalf("request %d refused inside the cap", i)
		}
	}
	if d.Allow("198.51.100.7") {
		t.Fatal("request over the cap allowed")
	}
	if !d.Allow("198.51.100.8") {
		t.Fatal("another key shares the count")
	}
	d.Refund("198.51.100.7")
	if !d.Allow("198.51.100.7") || d.Allow("198.51.100.7") {
		t.Fatal("want exactly one back after Refund")
	}
	c.Advance(22*time.Hour + 59*time.Minute)
	if d.Allow("198.51.100.7") {
		t.Fatal("count refilled inside the UTC day")
	}
	c.Advance(time.Minute)
	if !d.Allow("198.51.100.7") {
		t.Fatal("count not reset at UTC midnight")
	}

	// Two /64s of one /48 share its cap; a /64 of another /48 does not.
	d = NewDaily(4).WithClock(c)
	for i := 0; i < 2; i++ {
		if !d.Allow("2001:db8:1:1::/64") || !d.Allow("2001:db8:1:2::/64") {
			t.Fatalf("round %d refused inside the /48 cap", i)
		}
	}
	if d.Allow("2001:db8:1:3::/64") {
		t.Fatal("a fresh /64 inside a spent /48 allowed")
	}
	if !d.Allow("2001:db8:2:1::/64") {
		t.Fatal("another /48 refused")
	}
}

func TestNet48(t *testing.T) {
	defer testutil.Recover(t)
	for in, want := range map[string]string{
		"2001:db8:1:2::/64": "2001:db8:1::/48",
		"198.51.100.7":      "",
		"":                  "",
	} {
		if got := Net48(in); got != want {
			t.Fatalf("Net48(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestWithClock(t *testing.T) {
	defer testutil.Recover(t)
	c := clock.NewFake(testutil.T0)
	l := NewPerMinute(1).WithClock(c)
	if !l.Allow("a") || l.Allow("a") {
		t.Fatal("burst of 1")
	}
	c.Advance(time.Minute)
	if !l.Allow("a") {
		t.Fatal("token not back after the injected clock moved a minute")
	}
}
