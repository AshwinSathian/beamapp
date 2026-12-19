// Package ratelimit provides per-client token buckets and the one trusted way to find a client's IP.
package ratelimit

import (
	"container/list"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"

	"beamapp/server/internal/clock"
)

// MaxKeys bounds memory: least recently used keys are evicted beyond it (an evicted key starts fresh).
const MaxKeys = 10_000

// ClientIP returns the client address used for every limit.
// If r.RemoteAddr is loopback (cloudflared) and CF-Connecting-IP holds a valid IP, that IP is used;
// otherwise the host part of r.RemoteAddr. IPv4-mapped IPv6 is reported as IPv4. IPv6 is reduced to its
// /64 prefix, e.g. "2001:db8:1:2::/64".
func ClientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	addr, _ := netip.ParseAddr(host)
	addr = addr.WithZone("").Unmap()
	if addr.IsLoopback() {
		if cf, err := netip.ParseAddr(strings.TrimSpace(r.Header.Get("CF-Connecting-IP"))); err == nil {
			addr = cf.WithZone("").Unmap()
		}
	}
	if !addr.IsValid() {
		return host
	}
	if addr.Is6() {
		return netip.PrefixFrom(addr, 64).Masked().String()
	}
	return addr.String()
}

// Limiter is a set of token buckets keyed by string (normally ClientIP).
// Contract for tests in this package: the unexported field now (func() time.Time) supplies the time and
// size() reports the number of tracked keys.
type Limiter struct {
	now   func() time.Time
	every time.Duration // refill interval per token
	burst int

	mu  sync.Mutex
	m   map[string]*list.Element // value: *entry
	lru *list.List               // front = most recent
}

type entry struct {
	key string
	lim *rate.Limiter
}

func newLimiter(n int, per time.Duration) *Limiter {
	return &Limiter{now: time.Now, every: per / time.Duration(n), burst: n, m: map[string]*list.Element{}, lru: list.New()}
}

// NewPerMinute allows a burst of n and refills n per minute.
func NewPerMinute(n int) *Limiter { return newLimiter(n, time.Minute) }

// NewPerHour allows a burst of n and refills n per hour.
func NewPerHour(n int) *Limiter { return newLimiter(n, time.Hour) }

// Net48 returns the /48 that holds an IPv6 key from ClientIP ("2001:db8:1:2::/64" -> "2001:db8:1::/48"), or ""
// for an IPv4 key. One home or small office often gets a whole /56 or /48, so per-/64 limits alone are easy to
// step around; callers cap the /48 as well.
func Net48(key string) string {
	p, err := netip.ParsePrefix(key)
	if err != nil || !p.Addr().Is6() {
		return ""
	}
	return netip.PrefixFrom(p.Addr(), 48).Masked().String()
}

// Daily counts per key per UTC day: at most n per key, reset at UTC midnight, no refill in between (a token
// bucket would give n plus a day's refill inside one day). An IPv6 key also counts against its /48, capped at n
// too. Keys are kept only for the current day; each costs a paired slot, so the map stays small.
type Daily struct {
	now func() time.Time
	n   int

	mu  sync.Mutex
	day time.Time
	m   map[string]int
}

func NewDaily(n int) *Daily { return &Daily{now: time.Now, n: n, m: map[string]int{}} }

// WithClock makes d read the time from c.
func (d *Daily) WithClock(c clock.Clock) *Daily {
	d.now = c.Now
	return d
}

func (d *Daily) keys(key string) []string {
	if g := Net48(key); g != "" {
		return []string{key, g}
	}
	return []string{key}
}

// Allow counts one for key (and its /48) and reports whether that stayed within n. A refused call counts
// nothing.
func (d *Daily) Allow(key string) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	if day := d.now().UTC().Truncate(24 * time.Hour); !day.Equal(d.day) {
		d.day, d.m = day, map[string]int{}
	}
	ks := d.keys(key)
	for _, k := range ks {
		if d.m[k] >= d.n {
			return false
		}
	}
	for _, k := range ks {
		d.m[k]++
	}
	return true
}

// Refund gives back one Allow for key, e.g. when the work it paid for was refused further on.
func (d *Daily) Refund(key string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, k := range d.keys(key) {
		if d.m[k]--; d.m[k] <= 0 {
			delete(d.m, k)
		}
	}
}

// WithClock makes l read the time from c instead of the wall clock, so it follows the server's injected clock.
func (l *Limiter) WithClock(c clock.Clock) *Limiter {
	l.now = c.Now
	return l
}

// Allow consumes one token for key and reports whether it was available.
func (l *Limiter) Allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	el, ok := l.m[key]
	if ok {
		l.lru.MoveToFront(el)
	} else {
		el = l.lru.PushFront(&entry{key, rate.NewLimiter(rate.Every(l.every), l.burst)})
		l.m[key] = el
		if l.lru.Len() > MaxKeys {
			old := l.lru.Back()
			l.lru.Remove(old)
			delete(l.m, old.Value.(*entry).key)
		}
	}
	return el.Value.(*entry).lim.AllowN(l.now(), 1)
}

func (l *Limiter) size() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.m)
}
