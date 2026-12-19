package web

import (
	"io/fs"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"

	"beamapp/server/internal/testutil"
)

const origin = "https://beam.ashwinsathian.com"

func site() fstest.MapFS {
	return fstest.MapFS{
		"index.html":             {Data: []byte("<!doctype html><title>BeamApp</title>")},
		"sw.js":                  {Data: []byte("self.addEventListener('fetch',()=>{})")},
		"assets/app-abc123.js":   {Data: []byte("console.log(1)")},
		"fonts/figtree.woff2":    {Data: []byte("woff2")},
		"favicon.svg":            {Data: []byte("<svg/>")},
		"assets/nested/x-12.css": {Data: []byte("a{}")},
	}
}

func TestCSPExact(t *testing.T) {
	defer testutil.Recover(t)
	want := "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; font-src 'self'; img-src 'self' blob: data:; " +
		"connect-src 'self' wss://beam.ashwinsathian.com; worker-src 'self'; manifest-src 'self'; " +
		"frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
	if got := CSP(origin, false); got != want {
		t.Fatalf("CSP\n got: %s\nwant: %s", got, want)
	}
	// Dev: the e2e/dev server origin is http://127.0.0.1:8792 (testdata/e2e/config.json).
	dev := CSP("http://127.0.0.1:8792", true)
	if !strings.Contains(dev, "; connect-src 'self' ws://127.0.0.1:5173 ws://localhost:5173 ws://127.0.0.1:8792;") {
		t.Fatalf("dev CSP: %s", dev)
	}
	if strings.Contains(CSP(origin, false), "5173") {
		t.Fatal("the Vite origins must never appear in production")
	}
	if strings.Contains(strings.ReplaceAll(CSP(origin, false), "'wasm-unsafe-eval'", ""), "unsafe") {
		t.Fatal("no unsafe-* ever, except WebAssembly compilation (security.md 4)")
	}
}

func TestSecurityHeaders(t *testing.T) {
	defer testutil.Recover(t)
	h := httptest.NewRecorder().Header()
	SetSecurityHeaders(h, origin, false)
	want := map[string]string{
		"Content-Security-Policy":             CSP(origin, false),
		"Content-Security-Policy-Report-Only": "require-trusted-types-for 'script'",
		"Referrer-Policy":                     "no-referrer",
		"X-Content-Type-Options":              "nosniff",
		"Permissions-Policy":                  "camera=(self), microphone=(), geolocation=(), payment=(), usb=()",
		"Cross-Origin-Opener-Policy":          "same-origin",
	}
	for k, v := range want {
		if got := h.Get(k); got != v {
			t.Errorf("%s = %q, want %q", k, got, v)
		}
	}
}

func TestRoutesAndCaching(t *testing.T) {
	defer testutil.Recover(t)
	h := New(site(), origin, false)
	cases := []struct {
		path, status, cache, bodyHas string
		html                         bool
	}{
		{"/", "200", "no-cache, no-transform", "BeamApp", true},
		{"/index.html", "200", "no-cache, no-transform", "BeamApp", true},
		{"/r/AAAAAAAAAAAAAAAAAAAAAA", "200", "no-cache, no-transform", "BeamApp", true},
		{"/i/BBBBBBBBBBBBBBBBBBBBBB", "200", "no-cache, no-transform", "BeamApp", true},
		{"/sw.js", "200", "no-cache", "addEventListener", false},
		{"/assets/app-abc123.js", "200", "public, max-age=31536000, immutable", "console", false},
		{"/assets/nested/x-12.css", "200", "public, max-age=31536000, immutable", "a{}", false},
		{"/fonts/figtree.woff2", "200", "public, max-age=31536000, immutable", "woff2", false},
		{"/favicon.svg", "200", "public, max-age=3600", "svg", false},
		{"/nope", "404", "", "", false},
		{"/assets/", "404", "", "", false},
		{"/assets/missing.js", "404", "", "", false},
		{"/../go.mod", "404", "", "", false},
	}
	for _, tc := range cases {
		t.Run(tc.path, func(t *testing.T) {
			defer testutil.Recover(t)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest("GET", tc.path, nil))
			if got := itoa(rec.Code); got != tc.status {
				t.Fatalf("status %s, want %s", got, tc.status)
			}
			if tc.cache != "" && rec.Header().Get("Cache-Control") != tc.cache {
				t.Fatalf("Cache-Control %q, want %q", rec.Header().Get("Cache-Control"), tc.cache)
			}
			if !strings.Contains(rec.Body.String(), tc.bodyHas) {
				t.Fatalf("body %q lacks %q", rec.Body.String(), tc.bodyHas)
			}
			hasCSP := rec.Header().Get("Content-Security-Policy") != ""
			if tc.html && !hasCSP {
				t.Fatal("HTML response without CSP")
			}
			if rec.Header().Get("X-Content-Type-Options") != "nosniff" && rec.Code == 200 {
				t.Fatal("nosniff missing")
			}
		})
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/sw.js", nil))
	if rec.Header().Get("Service-Worker-Allowed") != "/" || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/javascript") {
		t.Fatalf("sw headers %v", rec.Header())
	}
}

func TestMissingBuild(t *testing.T) {
	defer testutil.Recover(t)
	h := New(fstest.MapFS{".gitkeep": {Data: nil}}, origin, false)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/", nil))
	if rec.Code != 503 {
		t.Fatalf("status %d, want 503 when index.html is missing", rec.Code)
	}
}

func TestEmbeddedIsUsable(t *testing.T) {
	// Infrastructure, passes before SRV-WEB: the embed works with or without a build.
	if _, err := fs.Stat(Embedded(), "."); err != nil {
		t.Fatal(err)
	}
}

func itoa(n int) string { return strconv.Itoa(n) }
