// Package metrics holds expvar counters. They are served only on the loopback metrics listener, never through
// the tunnel. Counter names never contain IPs, slot ids or tokens.
package metrics

import (
	"expvar"
	"net/http"
)

// Counter names. Close reasons are counted as "slot.close.<reason>".
const (
	SlotCreated    = "slot.created"
	SlotClaimed    = "slot.claimed"
	SlotActive     = "slot.active"
	WSJoined       = "ws.joined"
	WSRejected     = "ws.rejected"
	TurnMinted     = "turn.minted"
	TurnRevoked    = "turn.revoked"
	TurnRefused    = "turn.refused"
	LoginFailed    = "login.failed"
	LoginSucceeded = "login.succeeded"
	RateLimited    = "http.rate_limited"
)

// M is a set of counters. Unpublished, so tests can create many.
type M struct{ vars *expvar.Map }

func New() *M { return &M{vars: new(expvar.Map).Init()} }

func (m *M) Inc(name string) { m.vars.Add(name, 1) }

func (m *M) Get(name string) int64 {
	if v, ok := m.vars.Get(name).(*expvar.Int); ok {
		return v.Value()
	}
	return 0
}

// Handler serves all counters as one JSON object.
func (m *M) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(m.vars.String()))
	})
}
