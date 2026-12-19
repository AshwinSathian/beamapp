// Package web serves the embedded Svelte build with the cache rules and security headers in
// server.md 3 and security.md 4.
package web

import (
	"bytes"
	"embed"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"
)

//go:embed all:dist
var dist embed.FS

// Embedded returns the built app (web/ `npm run build` writes server/internal/web/dist). Before the first
// build it holds only .gitkeep; New then answers 503 so `go test` and `go run` still work.
func Embedded() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		panic(err) // the directory is embedded at compile time, so this cannot happen
	}
	return sub
}

// DevViteHosts are the Vite dev server hosts allowed in dev (CSP connect-src here, Origin checks in httpapi).
var DevViteHosts = []string{"127.0.0.1:5173", "localhost:5173"}

// CSP returns the exact Content-Security-Policy for origin (security.md 4). connect-src is 'self' plus the
// origin's WebSocket form (https -> wss, http -> ws). In dev, ws://127.0.0.1:5173 and ws://localhost:5173 (the
// Vite dev server) come first: dev connect-src = 'self' ws://127.0.0.1:5173 ws://localhost:5173 <origin-ws>.
func CSP(origin string, dev bool) string {
	ws := strings.Replace(origin, "http", "ws", 1) // https -> wss, http -> ws
	conn := "'self' "
	if dev {
		for _, h := range DevViteHosts {
			conn += "ws://" + h + " "
		}
	}
	conn += ws
	return "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; font-src 'self'; img-src 'self' blob: data:; " +
		"connect-src " + conn + "; worker-src 'self'; manifest-src 'self'; " +
		"frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
}

// SetSecurityHeaders sets every header in security.md 4 on h.
func SetSecurityHeaders(h http.Header, origin string, dev bool) {
	h.Set("Content-Security-Policy", CSP(origin, dev))
	h.Set("Content-Security-Policy-Report-Only", "require-trusted-types-for 'script'")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Permissions-Policy", "camera=(self), microphone=(), geolocation=(), payment=(), usb=()")
	h.Set("Cross-Origin-Opener-Policy", "same-origin")
	h.Set("Cache-Control", "no-cache, no-transform")
}

// New serves fsys:
//   - "/" and "/index.html": index.html, Cache-Control "no-cache, no-transform", security headers
//   - "/login", "/invites", "/r/*", "/i/*": index.html as above (SPA routes; Q59)
//   - "/sw.js": Cache-Control "no-cache", Content-Type text/javascript, Service-Worker-Allowed "/"
//   - "/assets/*", "/fonts/*": Cache-Control "public, max-age=31536000, immutable"
//   - other existing files (favicon.svg, ...): Cache-Control "public, max-age=3600"
//   - anything else: 404; directory listings never
//   - fsys without index.html: 503 for HTML routes
func New(fsys fs.FS, origin string, dev bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		p := path.Clean("/" + r.URL.Path)
		if p == "/" || p == "/index.html" || p == "/login" || p == "/invites" || strings.HasPrefix(p, "/r/") || strings.HasPrefix(p, "/i/") {
			body, err := fs.ReadFile(fsys, "index.html")
			if err != nil {
				http.Error(w, "BeamApp is not built yet", http.StatusServiceUnavailable)
				return
			}
			SetSecurityHeaders(w.Header(), origin, dev)
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			http.ServeContent(w, r, "index.html", zeroTime, bytes.NewReader(body))
			return
		}
		name := p[1:]
		body, err := fs.ReadFile(fsys, name) // fails for directories
		if err != nil {
			http.NotFound(w, r)
			return
		}
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		switch {
		case p == "/sw.js":
			h.Set("Cache-Control", "no-cache")
			h.Set("Content-Type", "text/javascript; charset=utf-8")
			h.Set("Service-Worker-Allowed", "/")
		case strings.HasPrefix(p, "/assets/") || strings.HasPrefix(p, "/fonts/"):
			h.Set("Cache-Control", "public, max-age=31536000, immutable")
		default:
			h.Set("Cache-Control", "public, max-age=3600")
		}
		http.ServeContent(w, r, name, zeroTime, bytes.NewReader(body))
	})
}

var zeroTime time.Time
