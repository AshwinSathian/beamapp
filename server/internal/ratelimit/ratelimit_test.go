package ratelimit

import (
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"beamapp/server/internal/testutil"
)

func TestClientIP(t *testing.T) {
	defer testutil.Recover(t)
	cases := []struct {
		name, remote, cf, want string
	}{
		{"loopback v4 trusts header", "127.0.0.1:51000", "203.0.113.5", "203.0.113.5"},
		{"loopback v6 trusts header", "[::1]:51000", "203.0.113.5", "203.0.113.5"},
		{"loopback without header", "127.0.0.1:51000", "", "127.0.0.1"},
		{"non-loopback ignores header", "192.168.1.20:4000", "203.0.113.5", "192.168.1.20"},
		{"malformed header falls back", "127.0.0.1:51000", "not-an-ip", "127.0.0.1"},
		{"header with port is malformed", "127.0.0.1:51000", "203.0.113.5:443", "127.0.0.1"},
		{"ipv6 header reduced to /64", "127.0.0.1:51000", "2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"},
		{"ipv6 remote reduced to /64", "[2001:db8:aa:bb:1::9]:443", "", "2001:db8:aa:bb::/64"},
		{"ipv4-mapped is v4", "127.0.0.1:51000", "::ffff:198.51.100.4", "198.51.100.4"},
		{"header whitespace trimmed", "127.0.0.1:51000", " 203.0.113.6 ", "203.0.113.6"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			defer testutil.Recover(t)
			r := httptest.NewRequest("GET", "/", nil)
			r.RemoteAddr = tc.remote
			if tc.cf != "" {
				r.Header.Set("CF-Connecting-IP", tc.cf)
			}
			if got := ClientIP(r); got != tc.want {
				t.Fatalf("ClientIP = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestSameV6PrefixSharesBucket(t *testing.T) {
	defer testutil.Recover(t)
	r1 := httptest.NewRequest("GET", "/", nil)
	r1.RemoteAddr = "[2001:db8:1:2::1]:1"
	r2 := httptest.NewRequest("GET", "/", nil)
	r2.RemoteAddr = "[2001:db8:1:2:ffff::2]:1"
	if ClientIP(r1) != ClientIP(r2) {
		t.Fatal("addresses in one /64 must share a key")
	}
}

func TestPerMinuteBurstAndRefill(t *testing.T) {
	defer testutil.Recover(t)
	now := testutil.T0
	l := NewPerMinute(10)
	l.now = func() time.Time { return now }
	for i := 0; i < 10; i++ {
		if !l.Allow("a") {
			t.Fatalf("request %d refused inside burst", i)
		}
	}
	if l.Allow("a") {
		t.Fatal("11th request allowed")
	}
	if !l.Allow("b") {
		t.Fatal("keys must be independent")
	}
	now = now.Add(6 * time.Second) // 10 per minute = one per 6 s
	if !l.Allow("a") {
		t.Fatal("token not refilled after 6 s")
	}
	if l.Allow("a") {
		t.Fatal("only one token should have refilled")
	}
}

func TestPerHour(t *testing.T) {
	defer testutil.Recover(t)
	now := testutil.T0
	l := NewPerHour(5)
	l.now = func() time.Time { return now }
	for i := 0; i < 5; i++ {
		l.Allow("k")
	}
	if l.Allow("k") {
		t.Fatal("6th allowed")
	}
	now = now.Add(12 * time.Minute)
	if !l.Allow("k") {
		t.Fatal("no refill after 12 min")
	}
}

func TestLRUBound(t *testing.T) {
	defer testutil.Recover(t)
	now := testutil.T0
	l := NewPerMinute(1)
	l.now = func() time.Time { return now }
	l.Allow("first")
	for i := 0; i < MaxKeys+50; i++ {
		l.Allow("k" + strconv.Itoa(i))
	}
	if n := l.size(); n > MaxKeys {
		t.Fatalf("tracking %d keys, max %d", n, MaxKeys)
	}
	if !l.Allow("first") {
		t.Fatal("an evicted key must start with a fresh bucket")
	}
}
