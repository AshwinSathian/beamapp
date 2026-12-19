package web

import (
	"net/http/httptest"
	"testing"
)

// ADR-0013: sending is open, so the owner pages (/login, /invites) and guest invite links (/i/*) are gone.
// They are not SPA routes any more; only / and /r/* serve the app.
func TestRemovedOwnerRoutesAre404(t *testing.T) {
	h := New(site(), origin, false)
	for _, p := range []string{"/login", "/invites", "/i/BBBBBBBBBBBBBBBBBBBBBB", "/login/x", "/nope"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", p, nil))
		if rec.Code != 404 {
			t.Fatalf("GET %s = %d, want 404", p, rec.Code)
		}
	}
}
