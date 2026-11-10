// Package signal is the WebSocket hub for signalling (protocol.md 2). It never parses the opaque payload d.
package signal

import (
	"context"
	"net/http"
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
// Resume-token expiry uses the injected clock.
type Hub struct {
	store        *slots.Store
	clock        clock.Clock
	metrics      *metrics.M
	pingEvery    time.Duration
	pongTimeout  time.Duration
	writeTimeout time.Duration
}

func NewHub(store *slots.Store, c clock.Clock, m *metrics.M) *Hub {
	panic("not implemented: SRV-SIGNAL")
}

// ServeHTTP upgrades and runs one connection: first message must be join or rejoin; then msg, active, bye
// and ping as in protocol.md 2. Every successful join or rejoin replies {"t":"joined","peer":bool,"resume":...}
// with a fresh single-use resume token (8 random bytes, base64url) valid signalling.resumeTokenTtlMs after
// this connection ends.
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) { panic("not implemented: SRV-SIGNAL") }

// Drain refuses new joins (close 1012) and closes every connection with 1012 when ctx is done.
func (h *Hub) Drain(ctx context.Context) { panic("not implemented: SRV-SIGNAL") }
