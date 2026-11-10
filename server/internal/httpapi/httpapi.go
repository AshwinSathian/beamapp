// Package httpapi wires the HTTP routes in server.md section 2. Handlers are thin: validation, one call into
// a domain package, JSON out. Errors are {"error":"<code>"}.
package httpapi

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"beamapp/server/internal/auth"
	"beamapp/server/internal/clock"
	"beamapp/server/internal/config"
	"beamapp/server/internal/metrics"
	"beamapp/server/internal/ratelimit"
	"beamapp/server/internal/signal"
	"beamapp/server/internal/slots"
	"beamapp/server/internal/turn"
	"beamapp/server/internal/web"
	"beamapp/spec"
)

// MaxBody bounds every JSON request body; larger bodies get 413 {"error":"too_large"}.
const MaxBody = 4096

const maxInviteLabel = 60 // server.md 2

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
func NewRouter(d Deps) http.Handler {
	a := &api{
		Deps:    d,
		create:  ratelimit.NewPerMinute(spec.P.Rate.CreatePerMinPerIP),
		redeem:  ratelimit.NewPerHour(spec.P.Rate.InviteRedeemPerHourPerIP),
		claim:   ratelimit.NewPerMinute(spec.P.Rate.ClaimJoinPerMinPerIP),
		turnLim: ratelimit.NewPerMinute(spec.P.Rate.TurnPerMinPerIP),
		origins: []string{d.Config.Origin},
	}
	if d.Config.Dev {
		for _, h := range web.DevViteHosts {
			a.origins = append(a.origins, "http://"+h)
		}
	}
	mux := http.NewServeMux()
	// Each path gets its method patterns plus a method-less fallback that answers 405 as JSON. The method
	// pattern is more specific, so it wins; everything else under /api/ is 404, and static is last (/).
	route := func(path string, byMethod map[string]http.HandlerFunc) {
		allow := make([]string, 0, len(byMethod))
		for m, h := range byMethod {
			mux.HandleFunc(m+" "+path, h)
			allow = append(allow, m)
		}
		sort.Strings(allow)
		mux.HandleFunc(path, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Allow", strings.Join(allow, ", "))
			writeErr(w, http.StatusMethodNotAllowed, "method_not_allowed")
		})
	}
	route("/api/login", map[string]http.HandlerFunc{"POST": a.login})
	route("/api/logout", map[string]http.HandlerFunc{"POST": a.owner(a.logout)})
	route("/api/session", map[string]http.HandlerFunc{"GET": a.session})
	route("/api/slots", map[string]http.HandlerFunc{"POST": a.createSlot})
	route("/api/slots/{slotId}/claim", map[string]http.HandlerFunc{"POST": a.claimSlot})
	route("/api/turn", map[string]http.HandlerFunc{"POST": a.turnCreds})
	route("/api/invites", map[string]http.HandlerFunc{"POST": a.owner(a.createInvite), "GET": a.owner(a.listInvites)})
	route("/api/invites/{id}", map[string]http.HandlerFunc{"DELETE": a.owner(a.deleteInvite)})
	route("/ws", map[string]http.HandlerFunc{"GET": a.ws})
	route("/healthz", map[string]http.HandlerFunc{"GET": func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = io.WriteString(w, "ok\n")
	}})
	notFound := func(w http.ResponseWriter, _ *http.Request) { writeErr(w, http.StatusNotFound, "not_found") }
	mux.HandleFunc("/api/", notFound)
	mux.HandleFunc("/api", notFound)
	if d.Static != nil {
		mux.Handle("/", d.Static)
	}
	return auth.SameOriginGuard(a.origins...)(mux)
}

type api struct {
	Deps
	create, redeem, claim, turnLim *ratelimit.Limiter
	origins                        []string
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(code)
	if v != nil {
		_ = json.NewEncoder(w).Encode(v)
	}
}

func writeErr(w http.ResponseWriter, code int, name string) {
	writeJSON(w, code, map[string]string{"error": name})
}

func (a *api) inc(name string) {
	if a.Metrics != nil {
		a.Metrics.Inc(name)
	}
}

// limited consumes one token of l for the caller's IP; false means a 429 was written.
func (a *api) limited(w http.ResponseWriter, r *http.Request, l *ratelimit.Limiter) bool {
	if l.Allow(ratelimit.ClientIP(r)) {
		return false
	}
	a.inc(metrics.RateLimited)
	writeErr(w, http.StatusTooManyRequests, "rate_limited")
	return true
}

// readJSON decodes a body capped at MaxBody into v: oversize -> 413, malformed or trailing data -> 400. An
// empty body leaves v untouched when optional.
func readJSON(w http.ResponseWriter, r *http.Request, v any, optional bool) bool {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, MaxBody))
	var tooBig *http.MaxBytesError
	switch {
	case errors.As(err, &tooBig):
		writeErr(w, http.StatusRequestEntityTooLarge, "too_large")
		return false
	case err != nil:
		writeErr(w, http.StatusBadRequest, "bad_request")
		return false
	case optional && len(bytes.TrimSpace(body)) == 0:
		return true
	}
	if json.Unmarshal(body, v) != nil { // rejects trailing data too
		writeErr(w, http.StatusBadRequest, "bad_request")
		return false
	}
	return true
}

func (a *api) isOwner(r *http.Request) bool {
	c, err := r.Cookie(auth.CookieName(a.Config.Dev))
	return err == nil && a.Sessions.Valid(c.Value)
}

func (a *api) owner(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !a.isOwner(r) {
			writeErr(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		h(w, r)
	}
}

// dec16 decodes 22 base64url characters into 16 bytes.
func dec16(s string) (b [16]byte, ok bool) {
	if len(s) != 22 {
		return b, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil || len(raw) != 16 {
		return b, false
	}
	copy(b[:], raw)
	return b, true
}

func enc16(b [16]byte) string { return base64.RawURLEncoding.EncodeToString(b[:]) }

func (a *api) login(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Passphrase string `json:"passphrase"`
	}
	if !readJSON(w, r, &req, false) {
		return
	}
	// Attempt serialises the 64 MiB argon2 verification and enforces the per-IP limit under one lock (Q37);
	// ctx makes a queued request leave when its client does.
	ok, delay, err := a.Throttle.AttemptCtx(r.Context(), ratelimit.ClientIP(r), func() bool {
		good, verr := auth.VerifyPassphrase(a.Config.OwnerHash, req.Passphrase)
		return verr == nil && good
	})
	switch {
	case errors.Is(err, auth.ErrThrottled):
		a.inc(metrics.RateLimited)
		writeErr(w, http.StatusTooManyRequests, "rate_limited")
		return
	case err != nil:
		return // client went away while queued
	}
	if delay > 0 {
		t := time.NewTimer(delay)
		defer t.Stop()
		select {
		case <-t.C:
		case <-r.Context().Done():
			return
		}
	}
	if !ok {
		a.inc(metrics.LoginFailed)
		writeErr(w, http.StatusUnauthorized, "bad_credentials")
		return
	}
	a.inc(metrics.LoginSucceeded)
	id, exp := a.Sessions.Create()
	http.SetCookie(w, auth.SessionCookie(id, exp, a.Config.Dev))
	writeJSON(w, http.StatusNoContent, nil)
}

func (a *api) logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(auth.CookieName(a.Config.Dev)); err == nil {
		a.Sessions.Revoke(c.Value)
	}
	http.SetCookie(w, auth.ClearSessionCookie(a.Config.Dev))
	writeJSON(w, http.StatusNoContent, nil)
}

func (a *api) session(w http.ResponseWriter, r *http.Request) {
	if !a.isOwner(r) {
		writeErr(w, http.StatusUnauthorized, "no_session")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"owner": true})
}

func (a *api) createSlot(w http.ResponseWriter, r *http.Request) {
	if a.Hub.Draining() {
		writeErr(w, http.StatusServiceUnavailable, "capacity")
		return
	}
	if a.limited(w, r, a.create) {
		return
	}
	ip := ratelimit.ClientIP(r)
	guest, inviteID := false, ""
	if !a.isOwner(r) {
		token, found := strings.CutPrefix(r.Header.Get("Authorization"), "Invite ")
		if !found || token == "" {
			writeErr(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		// Redeem limiter first (server.md 2: it applies with an invite), then the read-only check, so capacity
		// answers (503/429) never tell a prober that a token is live.
		if a.limited(w, r, a.redeem) {
			return
		}
		if err := a.Invites.Check(token); err != nil {
			a.inviteErr(w, err)
			return
		}
		// Capacity first: a 503/429 must not burn the invite (Q41).
		if !a.slotCapacity(w, a.Store.CanCreate(ip)) {
			return
		}
		inv, err := a.Invites.Redeem(token)
		if err != nil {
			a.inviteErr(w, err)
			return
		}
		guest, inviteID = true, inv.ID
	}
	sl, tok, err := a.Store.Create(ip, guest, inviteID)
	if !a.slotCapacity(w, err) {
		return
	}
	a.inc(metrics.SlotCreated)
	writeJSON(w, http.StatusCreated, map[string]string{
		"slotId": enc16(sl.ID), "senderToken": enc16(tok),
		"expiresAt": sl.CreatedAt.Add(time.Duration(spec.P.Slot.CreatedTtlMs) * time.Millisecond).UTC().Format(time.RFC3339),
	})
}

func (a *api) inviteErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, auth.ErrInviteUsed):
		writeErr(w, http.StatusForbidden, "invite_used")
	case errors.Is(err, auth.ErrInviteExpired):
		writeErr(w, http.StatusForbidden, "invite_expired")
	default:
		writeErr(w, http.StatusUnauthorized, "unauthorized")
	}
}

// slotCapacity writes the response for a capacity error and reports whether err was nil.
func (a *api) slotCapacity(w http.ResponseWriter, err error) bool {
	switch {
	case err == nil:
		return true
	case errors.Is(err, slots.ErrIPLimit):
		writeErr(w, http.StatusTooManyRequests, "too_many_slots")
	default: // ErrLimit, or a failing random source
		writeErr(w, http.StatusServiceUnavailable, "capacity")
	}
	return false
}

func (a *api) claimSlot(w http.ResponseWriter, r *http.Request) {
	if a.limited(w, r, a.claim) {
		return
	}
	id, ok := dec16(r.PathValue("slotId"))
	if !ok {
		writeErr(w, http.StatusNotFound, "slot_not_found")
		return
	}
	tok, err := a.Store.Claim(id)
	if !a.slotLookup(w, err) {
		return
	}
	a.inc(metrics.SlotClaimed)
	writeJSON(w, http.StatusOK, map[string]string{"receiverToken": enc16(tok)})
}

// slotLookup writes the response for a store lookup error and reports whether err was nil.
func (a *api) slotLookup(w http.ResponseWriter, err error) bool {
	switch {
	case err == nil:
		return true
	case errors.Is(err, slots.ErrNotFound):
		writeErr(w, http.StatusNotFound, "slot_not_found")
	case errors.Is(err, slots.ErrExpired):
		writeErr(w, http.StatusGone, "slot_expired")
	case errors.Is(err, slots.ErrAlreadyClaimed):
		writeErr(w, http.StatusConflict, "already_claimed")
	default:
		writeErr(w, http.StatusInternalServerError, "internal")
	}
	return false
}

func (a *api) turnCreds(w http.ResponseWriter, r *http.Request) {
	if a.limited(w, r, a.turnLim) {
		return
	}
	var req struct {
		SlotID string `json:"slotId"`
		Role   string `json:"role"`
		Token  string `json:"token"`
	}
	if !readJSON(w, r, &req, false) {
		return
	}
	role := slots.Role(req.Role)
	if role != slots.Sender && role != slots.Receiver {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	idb, ok := dec16(req.SlotID)
	if !ok {
		writeErr(w, http.StatusNotFound, "slot_not_found")
		return
	}
	tokb, ok := dec16(req.Token)
	if !ok {
		writeErr(w, http.StatusForbidden, "bad_token")
		return
	}
	id := slots.ID(idb)
	sl, err := a.Store.Authenticate(id, role, slots.Token(tokb))
	if errors.Is(err, slots.ErrBadToken) {
		writeErr(w, http.StatusForbidden, "bad_token")
		return
	}
	if !a.slotLookup(w, err) {
		return
	}
	if sl.State != slots.Paired && sl.State != slots.Active {
		writeErr(w, http.StatusConflict, "not_paired")
		return
	}
	servers, err := a.Turn.ForSlot(r.Context(), id, role)
	switch {
	case errors.Is(err, turn.ErrSlotCap):
		a.inc(metrics.TurnRefused)
		writeErr(w, http.StatusTooManyRequests, "slot_cap")
		return
	case err != nil: // ErrDisabled, ErrDailyCap, ErrUpstream, client gone
		a.inc(metrics.TurnRefused)
		if errors.Is(err, turn.ErrUpstream) {
			slog.Warn("turn mint failed", "event", "turn_upstream")
		}
		writeErr(w, http.StatusServiceUnavailable, "relay_disabled")
		return
	}
	// The slot may have closed while Cloudflare was minting; its close hook has then already run, so revoke
	// here rather than hand out a credential nobody will revoke (Q41).
	if _, err := a.Store.Get(id); err != nil {
		a.Turn.RevokeSlot(r.Context(), id)
		a.inc(metrics.TurnRefused)
		writeErr(w, http.StatusServiceUnavailable, "relay_disabled")
		return
	}
	a.inc(metrics.TurnMinted)
	writeJSON(w, http.StatusOK, map[string]any{"iceServers": servers, "ttl": spec.P.Turn.CredentialTTLSec})
}

func (a *api) createInvite(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Label string `json:"label"`
	}
	if !readJSON(w, r, &req, true) {
		return
	}
	if utf8.RuneCountInString(req.Label) > maxInviteLabel {
		writeErr(w, http.StatusBadRequest, "bad_request")
		return
	}
	inv, token := a.Invites.Create(req.Label)
	writeJSON(w, http.StatusCreated, map[string]any{
		"inviteId": inv.ID, "token": token, "expiresAt": inv.ExpiresAt.UTC().Format(time.RFC3339),
	})
}

func (a *api) listInvites(w http.ResponseWriter, _ *http.Request) {
	list := a.Invites.List()
	if list == nil {
		list = []auth.Invite{}
	}
	writeJSON(w, http.StatusOK, list)
}

func (a *api) deleteInvite(w http.ResponseWriter, r *http.Request) {
	if err := a.Invites.Revoke(r.PathValue("id")); err != nil {
		writeErr(w, http.StatusNotFound, "not_found")
		return
	}
	writeJSON(w, http.StatusNoContent, nil)
}

// ws mounts the hub behind an exact Origin check: the hub accepts upgrades with InsecureSkipVerify (Q39), so a
// missing, sibling-subdomain or otherwise different Origin must be refused here, before the upgrade.
func (a *api) ws(w http.ResponseWriter, r *http.Request) {
	o := r.Header.Get("Origin")
	if o == "" || !slices.Contains(a.origins, o) {
		writeErr(w, http.StatusForbidden, "bad_origin")
		return
	}
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" {
		writeErr(w, http.StatusForbidden, "bad_origin")
		return
	}
	a.Hub.ServeHTTP(w, r)
}
