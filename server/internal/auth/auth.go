// Package auth holds the request guard that keeps sibling subdomains from making state-changing requests
// (server.md 1, security.md 3). Sending is open to anyone (ADR-0013), so there are no sessions or invites.
package auth

import "net/http"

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
