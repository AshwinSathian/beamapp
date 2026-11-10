// Package auth: owner passphrase, sessions, guest invites, cookies and request guards (server.md 1, 2).
package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/argon2"

	"beamapp/server/internal/clock"
	"beamapp/spec"
)

var (
	ErrInviteUsed    = errors.New("invite already used")
	ErrInviteExpired = errors.New("invite expired")
	ErrInviteUnknown = errors.New("invite unknown or revoked")
	ErrThrottled     = errors.New("too many failed logins")
	ErrBadHash       = errors.New("malformed passphrase hash")
)

const (
	saltLen = 16
	keyLen  = 32
)

var b64 = base64.RawStdEncoding

// HashPassphrase returns an argon2id PHC string:
// $argon2id$v=19$m=<auth.argon2MemoryKiB>,t=<auth.argon2Time>,p=<auth.argon2Threads>$<salt>$<hash>
// with a 16-byte random salt, a 32-byte key, both standard base64 without padding.
func HashPassphrase(pass string) (string, error) {
	salt := make([]byte, saltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	a := spec.P.Auth
	key := argon2.IDKey([]byte(pass), salt, uint32(a.Argon2Time), uint32(a.Argon2MemoryKiB), uint8(a.Argon2Threads), keyLen)
	return fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s",
		a.Argon2MemoryKiB, a.Argon2Time, a.Argon2Threads, b64.EncodeToString(salt), b64.EncodeToString(key)), nil
}

// VerifyPassphrase checks pass against phc in constant time, using the parameters stored in phc.
// ErrBadHash if phc is not a well-formed argon2id PHC string.
func VerifyPassphrase(phc, pass string) (bool, error) {
	p := strings.Split(phc, "$")
	if len(p) != 6 || p[0] != "" || p[1] != "argon2id" || p[2] != "v=19" {
		return false, ErrBadHash
	}
	var m, t uint32
	var th uint8
	var tail string
	if n, err := fmt.Sscanf(p[3]+"!", "m=%d,t=%d,p=%d%s", &m, &t, &th, &tail); n != 4 || err != nil || tail != "!" {
		return false, ErrBadHash
	}
	salt, err1 := b64.DecodeString(p[4])
	want, err2 := b64.DecodeString(p[5])
	if err1 != nil || err2 != nil || len(salt) < saltLen || len(want) != keyLen || m == 0 || t == 0 || th == 0 ||
		m > 4*uint32(spec.P.Auth.Argon2MemoryKiB) || t > 10 || th > 4 { // bound work from a hostile hash
		return false, ErrBadHash
	}
	got := argon2.IDKey([]byte(pass), salt, t, m, th, uint32(len(want)))
	return subtle.ConstantTimeCompare(got, want) == 1, nil
}

// token128 is 16 random bytes as base64url (22 characters).
func token128() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		panic(err) // crypto/rand failing is unrecoverable
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

// Sessions are in-memory owner sessions with 128-bit random ids (base64url), valid auth.sessionTtlMs.
type Sessions struct {
	clock clock.Clock
	mu    sync.Mutex
	m     map[string]time.Time
}

func NewSessions(c clock.Clock) *Sessions { return &Sessions{clock: c, m: map[string]time.Time{}} }

func (s *Sessions) Create() (id string, expires time.Time) {
	id = token128()
	expires = s.clock.Now().Add(time.Duration(spec.P.Auth.SessionTTLMs) * time.Millisecond)
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.clock.Now()
	for k, e := range s.m { // sweep expired so the map cannot grow without bound
		if !now.Before(e) {
			delete(s.m, k)
		}
	}
	s.m[id] = expires
	return id, expires
}

func (s *Sessions) Valid(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.m[id]
	if ok && !s.clock.Now().Before(e) {
		delete(s.m, id)
		return false
	}
	return ok
}

func (s *Sessions) Revoke(id string) {
	s.mu.Lock()
	delete(s.m, id)
	s.mu.Unlock()
}

// Invite is what the owner sees. The token itself is never stored; only its SHA-256.
type Invite struct {
	ID        string    `json:"inviteId"`
	Label     string    `json:"label"`
	ExpiresAt time.Time `json:"expiresAt"`
	Used      bool      `json:"used"`
}

// Invites are single-use guest tokens (128-bit, base64url), valid auth.inviteTtlMs.
type Invites struct {
	clock  clock.Clock
	mu     sync.Mutex
	byHash map[[32]byte]*Invite // keyed by SHA-256 of the token
	order  []*Invite            // creation order for List
}

func NewInvites(c clock.Clock) *Invites {
	return &Invites{clock: c, byHash: map[[32]byte]*Invite{}}
}

func (i *Invites) Create(label string) (inv Invite, token string) {
	token = token128()
	inv = Invite{
		ID: token128(), Label: label,
		ExpiresAt: i.clock.Now().Add(time.Duration(spec.P.Auth.InviteTTLMs) * time.Millisecond),
	}
	i.mu.Lock()
	defer i.mu.Unlock()
	i.prune()
	cp := inv
	i.byHash[sha256.Sum256([]byte(token))] = &cp
	i.order = append(i.order, &cp)
	return inv, token
}

// prune drops used or long-expired invites (more than inviteTtlMs past expiry) so memory stays bounded.
func (i *Invites) prune() {
	cutoff := i.clock.Now().Add(-time.Duration(spec.P.Auth.InviteTTLMs) * time.Millisecond)
	keep := i.order[:0:0]
	for _, p := range i.order {
		if p.ExpiresAt.Before(cutoff) {
			continue
		}
		keep = append(keep, p)
	}
	if len(keep) == len(i.order) {
		return
	}
	i.order = keep
	for h, q := range i.byHash {
		if q.ExpiresAt.Before(cutoff) {
			delete(i.byHash, h)
		}
	}
}

// Check is a read-only Redeem: same errors, nothing consumed.
func (i *Invites) Check(token string) error {
	i.mu.Lock()
	defer i.mu.Unlock()
	p, ok := i.byHash[sha256.Sum256([]byte(token))]
	switch {
	case !ok:
		return ErrInviteUnknown
	case p.Used:
		return ErrInviteUsed
	case !i.clock.Now().Before(p.ExpiresAt):
		return ErrInviteExpired
	}
	return nil
}

// Redeem marks the invite used. ErrInviteUsed, ErrInviteExpired, ErrInviteUnknown (also for revoked).
func (i *Invites) Redeem(token string) (Invite, error) {
	i.mu.Lock()
	defer i.mu.Unlock()
	p, ok := i.byHash[sha256.Sum256([]byte(token))]
	switch {
	case !ok:
		return Invite{}, ErrInviteUnknown
	case p.Used:
		return Invite{}, ErrInviteUsed
	case !i.clock.Now().Before(p.ExpiresAt):
		return Invite{}, ErrInviteExpired
	}
	p.Used = true
	return *p, nil
}

func (i *Invites) Revoke(id string) error {
	i.mu.Lock()
	defer i.mu.Unlock()
	for n, p := range i.order {
		if p.ID == id {
			i.order = append(i.order[:n:n], i.order[n+1:]...)
			for h, q := range i.byHash {
				if q == p {
					delete(i.byHash, h)
				}
			}
			return nil
		}
	}
	return ErrInviteUnknown
}

func (i *Invites) List() []Invite {
	i.mu.Lock()
	defer i.mu.Unlock()
	out := make([]Invite, len(i.order))
	for n, p := range i.order {
		out[n] = *p
	}
	return out
}

// SameOriginGuard rejects state-changing requests (anything but GET, HEAD, OPTIONS) with 403
// {"error":"bad_origin"} unless Origin equals one of allowed exactly and Sec-Fetch-Site, when present, is
// "same-origin". Production passes exactly config.origin; dev adds the Vite origins (server.md 6).
func SameOriginGuard(allowed ...string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.Method {
			case http.MethodGet, http.MethodHead, http.MethodOptions:
				next.ServeHTTP(w, r)
				return
			}
			o := r.Header.Get("Origin")
			ok := false
			for _, a := range allowed {
				ok = ok || (o != "" && o == a)
			}
			if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" {
				ok = false
			}
			if !ok {
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("Cache-Control", "no-store")
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"error":"bad_origin"}`))
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// LoginThrottle limits passphrase guessing without letting an attacker lock the owner out.
type LoginThrottle struct {
	clock      clock.Clock
	inflight   map[string]struct{} // ips with a queued or running AttemptCtx
	attemptSem chan struct{}       // capacity 1: serialises Attempt/AttemptCtx, one passphrase verification at a time
	mu         sync.Mutex
	fails      map[string][]time.Time // per-IP failure times, last 15 minutes
	global     [60]bucket             // permitted attempts per minute, last hour
	nextSweep  time.Time
}

type bucket struct {
	min int64 // unix minute
	n   int
}

const sweepAbove = 1024 // len(fails) beyond which stale IPs are swept (at most once a minute)

func NewLoginThrottle(c clock.Clock) *LoginThrottle {
	return &LoginThrottle{clock: c, fails: map[string][]time.Time{}, attemptSem: make(chan struct{}, 1), inflight: map[string]struct{}{}}
}

// recent drops entries older than window; ts is ascending.
func recent(ts []time.Time, now time.Time, window time.Duration) []time.Time {
	n := 0
	for n < len(ts) && !ts[n].After(now.Add(-window)) {
		n++
	}
	return ts[n:]
}

// Before is called before every login attempt. It returns ErrThrottled once ip has
// rate.loginFailuresPer15MinPerIp failures in the last 15 minutes. Across all IPs, attempts beyond
// rate.loginGlobalPerHourBeforeDelay in the last hour get delay = rate.loginGlobalDelayMs (never refused).
//
// Before only sees failures already recorded, so parallel callers that verify between Before and Failed
// all pass. The SRV-HTTP login handler MUST call Attempt instead (docs/open-questions.md Q37).
func (t *LoginThrottle) Before(ip string) (delay time.Duration, err error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.clock.Now()
	if len(t.fails) > sweepAbove && !now.Before(t.nextSweep) {
		for k, v := range t.fails {
			if len(recent(v, now, 15*time.Minute)) == 0 {
				delete(t.fails, k)
			}
		}
		t.nextSweep = now.Add(time.Minute)
	}
	f := recent(t.fails[ip], now, 15*time.Minute)
	if len(f) == 0 {
		delete(t.fails, ip)
	} else {
		t.fails[ip] = f
	}
	if len(f) >= spec.P.Rate.LoginFailuresPer15MinPerIP {
		return 0, ErrThrottled
	}
	min := now.Unix() / 60
	total := 0
	for _, b := range t.global {
		if b.min > min-60 {
			total += b.n
		}
	}
	if total >= spec.P.Rate.LoginGlobalPerHourBeforeDelay {
		delay = time.Duration(spec.P.Rate.LoginGlobalDelayMs) * time.Millisecond
	}
	b := &t.global[min%60]
	if b.min != min {
		*b = bucket{min: min}
	}
	b.n++
	return delay, nil
}

// Failed records a failed attempt for ip.
func (t *LoginThrottle) Failed(ip string) {
	t.mu.Lock()
	t.fails[ip] = append(t.fails[ip], t.clock.Now())
	t.mu.Unlock()
}

// Attempt is Before, verify, and Failed (when verify returns false) as one step, serialised process-wide so
// only one 64 MiB argon2 verification runs at a time and in-flight attempts cannot bypass the per-IP limit.
// ErrThrottled means verify was not called. delay is the global delay Before returned; the caller applies it.
// Attempt keeps no queue limits; the SRV-HTTP login handler uses AttemptCtx.
func (t *LoginThrottle) Attempt(ip string, verify func() bool) (ok bool, delay time.Duration, err error) {
	return t.attempt(context.Background(), ip, verify, false)
}

// maxLoginWaiters caps queued-or-running AttemptCtx calls process-wide; beyond it ErrThrottled at once (Q42).
const maxLoginWaiters = 4

// key48 maps an IPv6 ClientIP "<v6>/64" to a "<v6>/48" failure key; "" for IPv4 and anything else.
func key48(ip string) string {
	p, err := netip.ParsePrefix(ip)
	if err != nil || !p.Addr().Is6() {
		return ""
	}
	return netip.PrefixFrom(p.Addr(), 48).Masked().String()
}

// blocked reports whether ip, or its IPv6 /48, is already over its failure limit (read only).
func (t *LoginThrottle) blocked(ip string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.clock.Now()
	for _, k := range []string{ip, key48(ip)} {
		if k != "" && len(recent(t.fails[k], now, 15*time.Minute)) >= spec.P.Rate.LoginFailuresPer15MinPerIP {
			return true
		}
	}
	return false
}

// AttemptCtx is Attempt that never queues unboundedly (docs/open-questions.md Q41, Q42): an ip already over
// its limit (per address or per IPv6 /48), a second concurrent attempt from the same ip, or more than
// maxLoginWaiters attempts overall return ErrThrottled without verifying; a done ctx returns ctx.Err().
func (t *LoginThrottle) AttemptCtx(ctx context.Context, ip string, verify func() bool) (ok bool, delay time.Duration, err error) {
	return t.attempt(ctx, ip, verify, true)
}

func (t *LoginThrottle) attempt(ctx context.Context, ip string, verify func() bool, strict bool) (ok bool, delay time.Duration, err error) {
	if strict {
		if t.blocked(ip) {
			return false, 0, ErrThrottled
		}
		t.mu.Lock()
		if _, busy := t.inflight[ip]; busy || len(t.inflight) >= maxLoginWaiters {
			t.mu.Unlock()
			return false, 0, ErrThrottled
		}
		t.inflight[ip] = struct{}{}
		t.mu.Unlock()
		defer func() {
			t.mu.Lock()
			delete(t.inflight, ip)
			t.mu.Unlock()
		}()
	}
	select {
	case t.attemptSem <- struct{}{}:
		defer func() { <-t.attemptSem }()
	case <-ctx.Done():
		return false, 0, ctx.Err()
	}
	if ctx.Err() != nil {
		return false, 0, ctx.Err()
	}
	if strict && t.blocked(ip) { // failures recorded while this call was queued
		return false, 0, ErrThrottled
	}
	if delay, err = t.Before(ip); err != nil {
		return false, 0, err
	}
	if ok = verify(); !ok {
		t.Failed(ip)
		if k := key48(ip); strict && k != "" {
			t.Failed(k)
		}
	}
	return ok, delay, nil
}

// CookieName is "__Host-s" in production and "s" in dev mode.
func CookieName(dev bool) string {
	if dev {
		return "s"
	}
	return "__Host-s"
}

// SessionCookie: Path=/, HttpOnly, SameSite=Strict, Max-Age from expires; Secure unless dev.
// Max-Age is the session TTL (server.md 1: 43200); the cookie is minted at Create, so expires is that TTL away.
func SessionCookie(id string, expires time.Time, dev bool) *http.Cookie {
	return &http.Cookie{
		Name: CookieName(dev), Value: id, Path: "/", HttpOnly: true, Secure: !dev,
		SameSite: http.SameSiteStrictMode, MaxAge: int(spec.P.Auth.SessionTTLMs / 1000),
	}
}

// ClearSessionCookie expires the cookie (MaxAge < 0) with the same name, path and flags.
func ClearSessionCookie(dev bool) *http.Cookie {
	return &http.Cookie{
		Name: CookieName(dev), Path: "/", HttpOnly: true, Secure: !dev,
		SameSite: http.SameSiteStrictMode, MaxAge: -1,
	}
}
