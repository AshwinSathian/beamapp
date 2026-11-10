// Package web serves the embedded Svelte build with the cache rules and security headers in
// server.md 3 and security.md 4.
package web

import (
	"embed"
	"io/fs"
	"net/http"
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

// CSP returns the exact Content-Security-Policy for origin (security.md 4). connect-src is 'self' plus the
// origin's WebSocket form (https -> wss, http -> ws). In dev, ws://127.0.0.1:5173 and ws://localhost:5173 (the
// Vite dev server) come first: dev connect-src = 'self' ws://127.0.0.1:5173 ws://localhost:5173 <origin-ws>.
func CSP(origin string, dev bool) string { panic("not implemented: SRV-WEB") }

// SetSecurityHeaders sets every header in security.md 4 on h.
func SetSecurityHeaders(h http.Header, origin string, dev bool) { panic("not implemented: SRV-WEB") }

// New serves fsys:
//   - "/" and "/index.html": index.html, Cache-Control "no-cache, no-transform", security headers
//   - "/r/*", "/i/*": index.html as above (SPA routes)
//   - "/sw.js": Cache-Control "no-cache", Content-Type text/javascript, Service-Worker-Allowed "/"
//   - "/assets/*", "/fonts/*": Cache-Control "public, max-age=31536000, immutable"
//   - other existing files (favicon.svg, ...): Cache-Control "public, max-age=3600"
//   - anything else: 404; directory listings never
//   - fsys without index.html: 503 for HTML routes
func New(fsys fs.FS, origin string, dev bool) http.Handler { panic("not implemented: SRV-WEB") }
