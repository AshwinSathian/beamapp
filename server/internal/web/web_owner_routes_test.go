package web

import (
	"net/http/httptest"
	"strings"
	"testing"
)

// Q59: /login and /invites are SPA routes (web/e2e/fixtures.ts loads /login directly); nothing else is.
func TestOwnerRoutesServeTheApp(t *testing.T) {
	h := New(site(), origin, false)
	for _, tc := range []struct {
		method, path string
		code         int
	}{
		{"GET", "/login", 200},
		{"GET", "/invites", 200},
		{"GET", "/login/x", 404},
		{"GET", "/invites/x", 404},
		{"GET", "/nope", 404},
		{"POST", "/login", 405},
	} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(tc.method, tc.path, nil))
		if rec.Code != tc.code {
			t.Fatalf("%s %s = %d, want %d", tc.method, tc.path, rec.Code, tc.code)
		}
		if tc.code == 200 {
			if !strings.Contains(rec.Body.String(), "BeamApp") ||
				rec.Header().Get("Content-Security-Policy") != CSP(origin, false) ||
				rec.Header().Get("Cache-Control") != "no-cache, no-transform" {
				t.Fatalf("%s: not served like /: %v", tc.path, rec.Header())
			}
		}
	}
}
