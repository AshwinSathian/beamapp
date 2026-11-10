// Package auth: owner passphrase, sessions, guest invites, cookies and request guards (server.md 1, 2).
package auth

import (
	"errors"
	"net/http"
	"time"

	"beamapp/server/internal/clock"
)

var (
	ErrInviteUsed    = errors.New("invite already used")
	ErrInviteExpired = errors.New("invite expired")
	ErrInviteUnknown = errors.New("invite unknown or revoked")
	ErrThrottled     = errors.New("too many failed logins")
	ErrBadHash       = errors.New("malformed passphrase hash")
)

// HashPassphrase returns an argon2id PHC string:
// $argon2id$v=19$m=<auth.argon2MemoryKiB>,t=<auth.argon2Time>,p=<auth.argon2Threads>$<salt>$<hash>
// with a 16-byte random salt, a 32-byte key, both standard base64 without padding.
func HashPassphrase(pass string) (string, error) { panic("not implemented: SRV-AUTH") }

// VerifyPassphrase checks pass against phc in constant time, using the parameters stored in phc.
// ErrBadHash if phc is not a well-formed argon2id PHC string.
func VerifyPassphrase(phc, pass string) (bool, error) { panic("not implemented: SRV-AUTH") }

// Sessions are in-memory owner sessions with 128-bit random ids (base64url), valid auth.sessionTtlMs.
type Sessions struct{ clock clock.Clock }

func NewSessions(c clock.Clock) *Sessions                  { panic("not implemented: SRV-AUTH") }
func (s *Sessions) Create() (id string, expires time.Time) { panic("not implemented: SRV-AUTH") }
func (s *Sessions) Valid(id string) bool                   { panic("not implemented: SRV-AUTH") }
func (s *Sessions) Revoke(id string)                       { panic("not implemented: SRV-AUTH") }

// Invite is what the owner sees. The token itself is never stored; only its SHA-256.
type Invite struct {
	ID        string    `json:"inviteId"`
	Label     string    `json:"label"`
	ExpiresAt time.Time `json:"expiresAt"`
	Used      bool      `json:"used"`
}

// Invites are single-use guest tokens (128-bit, base64url), valid auth.inviteTtlMs.
type Invites struct{ clock clock.Clock }

func NewInvites(c clock.Clock) *Invites                           { panic("not implemented: SRV-AUTH") }
func (i *Invites) Create(label string) (inv Invite, token string) { panic("not implemented: SRV-AUTH") }

// Redeem marks the invite used. ErrInviteUsed, ErrInviteExpired, ErrInviteUnknown (also for revoked).
func (i *Invites) Redeem(token string) (Invite, error) { panic("not implemented: SRV-AUTH") }
func (i *Invites) Revoke(id string) error              { panic("not implemented: SRV-AUTH") }
func (i *Invites) List() []Invite                      { panic("not implemented: SRV-AUTH") }

// SameOriginGuard rejects state-changing requests (anything but GET, HEAD, OPTIONS) with 403
// {"error":"bad_origin"} unless Origin equals one of allowed exactly and Sec-Fetch-Site, when present, is
// "same-origin". Production passes exactly config.origin; dev adds the Vite origins (server.md 6).
func SameOriginGuard(allowed ...string) func(http.Handler) http.Handler {
	panic("not implemented: SRV-AUTH")
}

// LoginThrottle limits passphrase guessing without letting an attacker lock the owner out.
type LoginThrottle struct{ clock clock.Clock }

func NewLoginThrottle(c clock.Clock) *LoginThrottle { panic("not implemented: SRV-AUTH") }

// Before is called before every login attempt. It returns ErrThrottled once ip has
// rate.loginFailuresPer15MinPerIp failures in the last 15 minutes. Across all IPs, attempts beyond
// rate.loginGlobalPerHourBeforeDelay in the last hour get delay = rate.loginGlobalDelayMs (never refused).
func (t *LoginThrottle) Before(ip string) (delay time.Duration, err error) {
	panic("not implemented: SRV-AUTH")
}

// Failed records a failed attempt for ip.
func (t *LoginThrottle) Failed(ip string) { panic("not implemented: SRV-AUTH") }

// CookieName is "__Host-s" in production and "s" in dev mode.
func CookieName(dev bool) string { panic("not implemented: SRV-AUTH") }

// SessionCookie: Path=/, HttpOnly, SameSite=Strict, Max-Age from expires; Secure unless dev.
func SessionCookie(id string, expires time.Time, dev bool) *http.Cookie {
	panic("not implemented: SRV-AUTH")
}

// ClearSessionCookie expires the cookie (MaxAge < 0) with the same name, path and flags.
func ClearSessionCookie(dev bool) *http.Cookie { panic("not implemented: SRV-AUTH") }
