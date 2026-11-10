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
