package auth

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"beamapp/server/internal/testutil"
)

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
