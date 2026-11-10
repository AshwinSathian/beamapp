// Package signal is the WebSocket hub for signalling (protocol.md 2). It never parses the opaque payload d.
package signal

import (
	"context"
	"net/http"
	"sync/atomic"
	"time"

	"beamapp/server/internal/clock"
	"beamapp/server/internal/metrics"
	"beamapp/server/internal/slots"
)

// Close codes (protocol.md 2). 1009 (message too big) is sent by the WebSocket library itself when a frame
// exceeds signalling.maxMessageBytes.
const (
	ClosePolicy    = 1008
	CloseTooBig    = 1009
	CloseRestart   = 1012
	CloseProto     = 4001
	CloseNoSlot    = 4004
	CloseRateLimit = 4008
	CloseRoleTaken = 4009
)

// Hub routes messages between the two peers of each slot.
//
// Contract for tests in this package: the unexported durations pingEvery, pongTimeout and writeTimeout are
// initialised by NewHub from spec.P.Signalling and may be shortened by tests before the first connection.
// draining is set by Drain before it starts waiting. Resume-token expiry uses the injected clock.
//
// Rules beyond protocol.md 2 (server.md 6):
//   - join and rejoin attempts are rate limited per ClientIP at rate.claimJoinPerMinPerIp (own limiter);
//     over the limit: {"t":"err","code":"rate_limited"} and close 4008.
//   - a msg whose d is longer than 12 KiB (12,288 bytes) gets {"t":"err","code":"too_large"} and close 1008;
//     a whole frame over signalling.maxMessageBytes is closed 1009 by the WebSocket library.
//   - a rejoin with a valid, unused resume token is accepted even while the old socket of that role is still
//     attached: the old socket is closed 1000 "replaced", the new one takes over, and the other peer gets no
//     peer notice.
//   - logs never contain tokens, resume tokens, IP addresses or d payloads.
type Hub struct {
	store        *slots.Store
	clock        clock.Clock
	metrics      *metrics.M
	pingEvery    time.Duration
	pongTimeout  time.Duration
	writeTimeout time.Duration
	draining     atomic.Bool
}

func NewHub(store *slots.Store, c clock.Clock, m *metrics.M) *Hub {
	panic("not implemented: SRV-SIGNAL")
}

// ServeHTTP upgrades and runs one connection: first message must be join or rejoin; then msg, active, bye
// and ping as in protocol.md 2. Every successful join or rejoin replies {"t":"joined","peer":bool,"resume":...}
// with a fresh single-use resume token (8 random bytes, base64url) valid signalling.resumeTokenTtlMs after
// this connection ends.
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) { panic("not implemented: SRV-SIGNAL") }

// Draining reports whether Drain has been called. It stays true afterwards (the process is shutting down);
// httpapi uses it to refuse new slots with 503 "capacity".
func (h *Hub) Draining() bool { return h.draining.Load() }

// Drain sets draining, from then on refuses new joins and rejoins with close 1012, and waits. It returns as soon as no connections remain, or when ctx is done, in which case it first
// closes every remaining connection with 1012. It never leaves goroutines behind.
func (h *Hub) Drain(ctx context.Context) { panic("not implemented: SRV-SIGNAL") }
