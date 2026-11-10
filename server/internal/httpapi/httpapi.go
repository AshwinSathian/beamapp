// Package httpapi wires the HTTP routes in server.md section 2. Handlers are thin: validation, one call into
// a domain package, JSON out. Errors are {"error":"<code>"}.
package httpapi

import (
	"net/http"

	"beamapp/server/internal/auth"
	"beamapp/server/internal/clock"
	"beamapp/server/internal/config"
	"beamapp/server/internal/metrics"
	"beamapp/server/internal/signal"
	"beamapp/server/internal/slots"
	"beamapp/server/internal/turn"
)

// MaxBody bounds every JSON request body; larger bodies get 413 {"error":"too_large"}.
const MaxBody = 4096

// Deps are the long-lived components the router needs. Static serves everything that is not /api, /ws or
// /healthz (normally web.New).
type Deps struct {
	Config   config.Config
	Clock    clock.Clock
	Store    *slots.Store
	Sessions *auth.Sessions
	Invites  *auth.Invites
	Throttle *auth.LoginThrottle
	Turn     *turn.Service
	Hub      *signal.Hub
	Metrics  *metrics.M
	Static   http.Handler
}

// NewRouter builds the handler: SameOriginGuard on state-changing routes, an exact Origin check on /ws
// (403 {"error":"bad_origin"}), per-route rate limits keyed by ratelimit.ClientIP using the rate.* params,
// JSON bodies capped at MaxBody.
//
// Error mapping (beyond server.md 2): unknown or malformed invite -> 401 "unauthorized"; expired invite ->
// 403 "invite_expired"; per-IP slot cap -> 429 "too_many_slots"; malformed slot id -> 404 "slot_not_found";
// unknown route under /api -> 404 "not_found"; wrong method -> 405 "method_not_allowed"; POST /api/slots while
// d.Hub.Draining() -> 503 "capacity"; turn ErrDisabled and ErrDailyCap -> 503 "relay_disabled", ErrSlotCap ->
// 429 "slot_cap". Rate limits per route as in server.md 2. Logs never carry tokens, IPs or passphrases.
func NewRouter(d Deps) http.Handler { panic("not implemented: SRV-HTTP") }
