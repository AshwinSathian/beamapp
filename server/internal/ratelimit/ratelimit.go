// Package ratelimit provides per-client token buckets and the one trusted way to find a client's IP.
package ratelimit

import (
	"net/http"
	"time"
)

// MaxKeys bounds memory: least recently used keys are evicted beyond it (an evicted key starts fresh).
const MaxKeys = 10_000

// ClientIP returns the client address used for every limit.
// If r.RemoteAddr is loopback (cloudflared) and CF-Connecting-IP holds a valid IP, that IP is used;
// otherwise the host part of r.RemoteAddr. IPv4-mapped IPv6 is reported as IPv4. IPv6 is reduced to its
// /64 prefix, e.g. "2001:db8:1:2::/64".
func ClientIP(r *http.Request) string { panic("not implemented: SRV-RATE") }

// Limiter is a set of token buckets keyed by string (normally ClientIP).
// Contract for tests in this package: the unexported field now (func() time.Time) supplies the time and
// size() reports the number of tracked keys.
type Limiter struct {
	now func() time.Time
}

// NewPerMinute allows a burst of n and refills n per minute.
func NewPerMinute(n int) *Limiter { panic("not implemented: SRV-RATE") }

// NewPerHour allows a burst of n and refills n per hour.
func NewPerHour(n int) *Limiter { panic("not implemented: SRV-RATE") }

// Allow consumes one token for key and reports whether it was available.
func (l *Limiter) Allow(key string) bool { panic("not implemented: SRV-RATE") }

func (l *Limiter) size() int { panic("not implemented: SRV-RATE") }
