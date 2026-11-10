package auth

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"beamapp/server/internal/clock"
	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

func TestHashPassphraseFormat(t *testing.T) {
	defer testutil.Recover(t)
	phc, err := HashPassphrase("correct horse battery staple")
	if err != nil {
		t.Fatal(err)
	}
	a := spec.P.Auth
	prefix := fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$", a.Argon2MemoryKiB, a.Argon2Time, a.Argon2Threads)
	if !strings.HasPrefix(phc, prefix) {
		t.Fatalf("phc %q lacks prefix %q", phc, prefix)
	}
	// 16-byte salt -> 22 chars, 32-byte key -> 43 chars, standard base64 without padding.
	if !regexp.MustCompile(`\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$`).MatchString(phc) {
		t.Fatalf("salt/hash encoding wrong: %q", phc)
	}
	again, _ := HashPassphrase("correct horse battery staple")
	if again == phc {
		t.Fatal("salt must be random")
	}
}

// Known answer: testdata/e2e/config.json holds this hash of "correct horse battery staple" with salt
// "beamapp-e2e-salt". It pins the exact PHC encoding (RawStdEncoding, 32-byte key) across implementations.
const e2eHash = "$argon2id$v=19$m=65536,t=3,p=1$YmVhbWFwcC1lMmUtc2FsdA$wz8XGps2yd0WraC2Lrvi7xivM3oSd0YRy88knygqMBk"

func TestVerifyKnownAnswer(t *testing.T) {
	defer testutil.Recover(t)
	ok, err := VerifyPassphrase(e2eHash, "correct horse battery staple")
	if err != nil || !ok {
		t.Fatalf("known-answer hash: ok=%v err=%v", ok, err)
	}
	if ok, _ := VerifyPassphrase(e2eHash, "correct horse battery stapler"); ok {
		t.Fatal("wrong passphrase accepted")
	}
}

func TestVerifyPassphrase(t *testing.T) {
	defer testutil.Recover(t)
	phc, _ := HashPassphrase("pässwörd ✓")
	cases := []struct {
		pass string
		ok   bool
	}{{"pässwörd ✓", true}, {"pässwörd", false}, {"", false}, {"PÄSSWÖRD ✓", false}}
	for _, c := range cases {
		got, err := VerifyPassphrase(phc, c.pass)
		if err != nil || got != c.ok {
			t.Errorf("Verify(%q) = %v, %v; want %v", c.pass, got, err, c.ok)
		}
	}
	for _, bad := range []string{"", "plain", "$argon2i$v=19$m=65536,t=3,p=1$AAAA$BBBB", "$argon2id$v=19$m=x,t=3,p=1$AAAA$BBBB"} {
		if _, err := VerifyPassphrase(bad, "x"); !errors.Is(err, ErrBadHash) {
			t.Errorf("Verify with %q: err = %v, want ErrBadHash", bad, err)
		}
	}
}

func TestSessions(t *testing.T) {
	defer testutil.Recover(t)
	c := clock.NewFake(testutil.T0)
	s := NewSessions(c)
	id, exp := s.Create()
	id2, _ := s.Create()
	if id == id2 || len(id) != 22 {
		t.Fatalf("ids %q %q must be distinct 22-char base64url", id, id2)
	}
	if want := testutil.T0.Add(time.Duration(spec.P.Auth.SessionTTLMs) * time.Millisecond); !exp.Equal(want) {
		t.Fatalf("expires %v, want %v", exp, want)
	}
	if !s.Valid(id) || s.Valid("nope") || s.Valid("") {
		t.Fatal("Valid wrong")
	}
	s.Revoke(id)
	if s.Valid(id) {
		t.Fatal("revoked session still valid")
	}
	c.Advance(time.Duration(spec.P.Auth.SessionTTLMs)*time.Millisecond + time.Second)
	if s.Valid(id2) {
		t.Fatal("expired session still valid")
	}
}

func TestInvites(t *testing.T) {
	defer testutil.Recover(t)
	c := clock.NewFake(testutil.T0)
	inv := NewInvites(c)
	a, tokA := inv.Create("Priya")
	_, tokB := inv.Create("")
	if tokA == tokB || len(tokA) != 22 || a.Label != "Priya" || a.Used {
		t.Fatalf("bad invite %+v %q", a, tokA)
	}
	if want := testutil.T0.Add(time.Duration(spec.P.Auth.InviteTTLMs) * time.Millisecond); !a.ExpiresAt.Equal(want) {
		t.Fatalf("expiry %v", a.ExpiresAt)
	}
	// Tokens are stored hashed: they must not appear in the store (printed through the pointer, so no
	// lock is copied), the listing, or its JSON.
	listJSON, _ := json.Marshal(inv.List())
	if dump := fmt.Sprintf("%+v %+v %s", inv, inv.List(), listJSON); strings.Contains(dump, tokA) || strings.Contains(dump, tokB) {
		t.Fatal("raw token stored or listed")
	}
	got, err := inv.Redeem(tokA)
	if err != nil || got.ID != a.ID {
		t.Fatalf("redeem: %+v %v", got, err)
	}
	if _, err := inv.Redeem(tokA); !errors.Is(err, ErrInviteUsed) {
		t.Fatalf("second redeem: %v", err)
	}
	if _, err := inv.Redeem("AAAAAAAAAAAAAAAAAAAAAA"); !errors.Is(err, ErrInviteUnknown) {
		t.Fatalf("unknown: %v", err)
	}
	l := inv.List()
	if len(l) != 2 {
		t.Fatalf("List len %d", len(l))
	}
	c2, tokC := inv.Create("revoke me")
	if err := inv.Revoke(c2.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := inv.Redeem(tokC); !errors.Is(err, ErrInviteUnknown) {
		t.Fatalf("revoked: %v", err)
	}
	if err := inv.Revoke("nope"); !errors.Is(err, ErrInviteUnknown) {
		t.Fatalf("revoke unknown: %v", err)
	}
	c.Advance(time.Duration(spec.P.Auth.InviteTTLMs)*time.Millisecond + time.Second)
	if _, err := inv.Redeem(tokB); !errors.Is(err, ErrInviteExpired) {
		t.Fatalf("expired: %v", err)
	}
}

func TestSameOriginGuard(t *testing.T) {
	defer testutil.Recover(t)
	const origin = "https://beam.ashwinsathian.com"
	h := SameOriginGuard(origin)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	cases := []struct {
		name, method, origin, site string
		want                       int
	}{
		{"GET without origin passes", "GET", "", "", 204},
		{"HEAD passes", "HEAD", "", "cross-site", 204},
		{"POST same origin", "POST", origin, "same-origin", 204},
		{"POST same origin, no fetch metadata", "POST", origin, "", 204},
		{"POST missing origin", "POST", "", "same-origin", 403},
		{"POST null origin", "POST", "null", "", 403},
		{"POST sibling subdomain", "POST", "https://yt.ashwinsathian.com", "same-site", 403},
		{"POST right origin but same-site", "POST", origin, "same-site", 403},
		{"POST cross-site", "POST", "https://evil.example", "cross-site", 403},
		{"POST http downgrade", "POST", "http://beam.ashwinsathian.com", "", 403},
		{"DELETE cross", "DELETE", "https://evil.example", "", 403},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(tc.method, "/api/x", nil)
			if tc.origin != "" {
				r.Header.Set("Origin", tc.origin)
			}
			if tc.site != "" {
				r.Header.Set("Sec-Fetch-Site", tc.site)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, r)
			if rec.Code != tc.want {
				t.Fatalf("status %d, want %d", rec.Code, tc.want)
			}
			if tc.want == 403 && !strings.Contains(rec.Body.String(), `"bad_origin"`) {
				t.Fatalf("body %q", rec.Body.String())
			}
		})
	}
}

// Dev passes the Vite origins too (server.md 6); every listed origin is accepted, nothing else is.
func TestSameOriginGuardDevSet(t *testing.T) {
	defer testutil.Recover(t)
	h := SameOriginGuard("http://127.0.0.1:8792", "http://127.0.0.1:5173", "http://localhost:5173")(
		http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	for o, want := range map[string]int{
		"http://127.0.0.1:8792": 204, "http://127.0.0.1:5173": 204, "http://localhost:5173": 204,
		"http://localhost:8792": 403, "http://127.0.0.1:5174": 403,
	} {
		r := httptest.NewRequest("POST", "/api/x", nil)
		r.Header.Set("Origin", o)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		if rec.Code != want {
			t.Errorf("origin %s: status %d, want %d", o, rec.Code, want)
		}
	}
}

func TestLoginThrottlePerIP(t *testing.T) {
	defer testutil.Recover(t)
	c := clock.NewFake(testutil.T0)
	th := NewLoginThrottle(c)
	n := spec.P.Rate.LoginFailuresPer15MinPerIP
	for i := 0; i < n; i++ {
		if _, err := th.Before("198.51.100.1"); err != nil {
			t.Fatalf("attempt %d: %v", i, err)
		}
		th.Failed("198.51.100.1")
	}
	if _, err := th.Before("198.51.100.1"); !errors.Is(err, ErrThrottled) {
		t.Fatalf("after %d failures: %v", n, err)
	}
	if _, err := th.Before("198.51.100.2"); err != nil {
		t.Fatalf("other IP throttled: %v", err)
	}
	c.Advance(15*time.Minute + time.Second)
	if _, err := th.Before("198.51.100.1"); err != nil {
		t.Fatalf("still throttled after 15 min: %v", err)
	}
}

func TestLoginThrottleGlobalDelaysNeverRefuses(t *testing.T) {
	defer testutil.Recover(t)
	c := clock.NewFake(testutil.T0)
	th := NewLoginThrottle(c)
	limit := spec.P.Rate.LoginGlobalPerHourBeforeDelay
	for i := 0; i < limit; i++ {
		d, err := th.Before(fmt.Sprintf("203.0.113.%d", i%250))
		if err != nil || d != 0 {
			t.Fatalf("attempt %d: delay %v err %v", i, d, err)
		}
	}
	d, err := th.Before("192.0.2.77")
	if err != nil {
		t.Fatalf("global limit must delay, not refuse: %v", err)
	}
	if want := time.Duration(spec.P.Rate.LoginGlobalDelayMs) * time.Millisecond; d != want {
		t.Fatalf("delay %v, want %v", d, want)
	}
	c.Advance(time.Hour + time.Second)
	if d, _ := th.Before("192.0.2.77"); d != 0 {
		t.Fatalf("delay persists after an hour: %v", d)
	}
}

func TestCookies(t *testing.T) {
	defer testutil.Recover(t)
	exp := testutil.T0.Add(12 * time.Hour)
	prod := SessionCookie("abc", exp, false)
	if prod.Name != "__Host-s" || CookieName(false) != "__Host-s" || !prod.Secure || !prod.HttpOnly ||
		prod.SameSite != http.SameSiteStrictMode || prod.Path != "/" || prod.Domain != "" || prod.Value != "abc" {
		t.Fatalf("prod cookie %+v", prod)
	}
	if prod.MaxAge <= 0 {
		t.Fatalf("MaxAge %d", prod.MaxAge)
	}
	dev := SessionCookie("abc", exp, true)
	if dev.Name != "s" || CookieName(true) != "s" || dev.Secure || !dev.HttpOnly || dev.SameSite != http.SameSiteStrictMode {
		t.Fatalf("dev cookie %+v", dev)
	}
	clr := ClearSessionCookie(false)
	if clr.Name != "__Host-s" || clr.MaxAge >= 0 || !clr.Secure || clr.Path != "/" {
		t.Fatalf("clear cookie %+v", clr)
	}
}
