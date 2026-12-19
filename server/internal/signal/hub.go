// Package signal is the WebSocket hub for signalling (protocol.md 2). It never parses the opaque payload d.
package signal

import (
	"context"
	"net/netip"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"beamapp/server/internal/clock"
	"beamapp/server/internal/metrics"
	"beamapp/server/internal/ratelimit"
	"beamapp/server/internal/slots"
	"beamapp/spec"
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
// Contract for tests in this package: the unexported durations pingEvery, pongTimeout and writeTimeout, and the
// limits msgsPerSec and relayBudget, are initialised by NewHub from spec.P.Signalling and may be changed by tests
// before the first connection.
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
//   - after join, each connection may send signalling.maxMsgsPerSec messages a second (bursts up to twice that
//     number); over that: {"t":"err","code":"rate_limited"} and close 4008. A slot relays at most
//     signalling.maxBytesPerSlot bytes of d over its life, both directions together; the msg that goes over gets
//     {"t":"err","code":"too_large"} and close 1008 (security.md T12: no tunnelling bulk data through the host).
//   - an active slot with no socket on either side for slot.unattendedActiveMs closes (slots.Unattended).
//   - logs never contain tokens, resume tokens, IP addresses or d payloads.
type Hub struct {
	store        *slots.Store
	clock        clock.Clock
	metrics      *metrics.M
	pingEvery    time.Duration
	pongTimeout  time.Duration
	writeTimeout time.Duration
	msgsPerSec   int // messages a connection may send per second after join (bursts of the same size)
	relayBudget  int // bytes of d a slot may relay over its life
	draining     atomic.Bool

	limiter *ratelimit.Limiter // join and rejoin attempts per ClientIP

	// mu guards everything below and is never held across a call into the slot store (its OnClose hook takes
	// mu), except Store.Unattended, which fires no hook. ponytail: one hub-wide mutex; shard per slot if signalling ever shows contention.
	mu      sync.Mutex
	rooms   map[slots.ID]*room
	resumes map[string]ref
	conns   map[*conn]struct{}
	preq    []*conn        // registered sockets that have not finished their first message yet, oldest first
	preIP   map[string]int // preq entries per ClientIP
	preNet  map[string]int // preq entries per IPv6 /48
	bg      int            // shutdown goroutines in flight (see async)
	empty   chan struct{}  // closed when conns and bg become empty; non-nil only while Drain waits
}

func NewHub(store *slots.Store, c clock.Clock, m *metrics.M) *Hub {
	sp := spec.P.Signalling
	h := &Hub{
		store: store, clock: c, metrics: m,
		pingEvery:    time.Duration(sp.PingMs) * time.Millisecond,
		pongTimeout:  time.Duration(sp.PongTimeoutMs) * time.Millisecond,
		writeTimeout: time.Duration(sp.WriteTimeoutMs) * time.Millisecond,
		msgsPerSec:   sp.MaxMsgsPerSec,
		relayBudget:  sp.MaxBytesPerSlot,
		limiter:      ratelimit.NewPerMinute(spec.P.Rate.ClaimJoinPerMinPerIP),
		rooms:        map[slots.ID]*room{},
		resumes:      map[string]ref{},
		conns:        map[*conn]struct{}{},
		preIP:        map[string]int{},
		preNet:       map[string]int{},
	}
	store.OnClose(h.slotClosed)
	return h
}

// Draining reports whether Drain has been called. It stays true afterwards (the process is shutting down);
// httpapi uses it to refuse new slots with 503 "capacity".
func (h *Hub) Draining() bool { return h.draining.Load() }

// Drain sets draining, from then on refuses new joins and rejoins with close 1012, and waits. It returns as
// soon as no connections remain, or when ctx is done, in which case it first closes every remaining
// connection with 1012. It never leaves goroutines behind.
func (h *Hub) Drain(ctx context.Context) {
	h.mu.Lock()
	h.draining.Store(true)
	h.mu.Unlock()
	if h.waitEmpty(ctx) {
		return
	}
	h.mu.Lock()
	cs := make([]*conn, 0, len(h.conns))
	for c := range h.conns {
		cs = append(cs, c)
	}
	h.mu.Unlock()
	var wg sync.WaitGroup
	for _, c := range cs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			// abort also bounds a shutdown that already holds c.once (kill, replace, reject)
			t := time.AfterFunc(drainCloseGrace, c.abort)
			defer t.Stop()
			c.shutdownWithin(CloseRestart, "restart", "", drainCloseGrace)
		}()
	}
	wg.Wait()
	// Every handler is now unwinding, and no socket can register any more (ServeHTTP checks draining under
	// mu), so this wait is finite. ctx is already done here, so it gets its own bound; leak_test.go requires an
	// empty hub when Drain returns. Worst case after ctx: drainCloseGrace (abort drops every TCP conn by then)
	// + drainFinalWait = 4 s, so 120 s + 4 s + 5 s Shutdown = 129 s stays below the launchd ExitTimeOut (130 s).
	gctx, gcancel := context.WithTimeout(context.Background(), drainFinalWait)
	defer gcancel()
	h.waitEmpty(gctx)
}

// Signalling limits not in spec/params.json (docs/open-questions.md Q39).
const (
	maxPreJoin         = 256             // sockets upgraded but without a valid first message; the oldest is evicted beyond it
	maxPreJoinPerIP    = 4               // the same, per ClientIP; extra sockets get rate_limited
	maxPreJoinPerNet48 = 16              // the same, summed over one IPv6 /48 (ClientIP folds to /64); the oldest of that /48 is evicted
	rejectGrace        = time.Second     // err frame and close handshake bound for rate_limited rejects and evictions
	drainCloseGrace    = time.Second     // per step bound of the 1012 close once Drain's ctx has expired
	drainFinalWait     = 3 * time.Second // wait for handlers to unwind after that
)

// preDone removes c from the pre-join set; idempotent. Caller holds h.mu.
func (h *Hub) preDone(c *conn) {
	if !c.pre {
		return
	}
	c.pre = false
	for i, p := range h.preq {
		if p == c {
			h.preq = append(h.preq[:i], h.preq[i+1:]...)
			break
		}
	}
	if h.preIP[c.ip]--; h.preIP[c.ip] <= 0 {
		delete(h.preIP, c.ip)
	}
	if c.net48 != "" {
		if h.preNet[c.net48]--; h.preNet[c.net48] <= 0 {
			delete(h.preNet, c.net48)
		}
	}
}

// net48 maps a ClientIP of the form "<v6>/64" to its /48 prefix; "" for IPv4 and anything else.
func net48(ip string) string {
	p, err := netip.ParsePrefix(ip)
	if err != nil {
		return ""
	}
	return netip.PrefixFrom(p.Addr(), 48).Masked().String()
}

// async runs f in a goroutine that Drain waits for. Must be called without h.mu.
func (h *Hub) async(f func()) {
	h.mu.Lock()
	h.bg++
	h.mu.Unlock()
	go func() {
		defer func() {
			h.mu.Lock()
			h.bg--
			h.signalEmpty()
			h.mu.Unlock()
		}()
		f()
	}()
}

// signalEmpty wakes Drain when nothing is left. Caller holds h.mu.
func (h *Hub) signalEmpty() {
	if len(h.conns) == 0 && h.bg == 0 && h.empty != nil {
		close(h.empty)
		h.empty = nil
	}
}

// waitEmpty blocks until no connections remain (true) or ctx ends (false).
func (h *Hub) waitEmpty(ctx context.Context) bool {
	h.mu.Lock()
	if len(h.conns) == 0 && h.bg == 0 {
		h.mu.Unlock()
		return true
	}
	if h.empty == nil {
		h.empty = make(chan struct{})
	}
	ch := h.empty
	h.mu.Unlock()
	select {
	case <-ch:
		return true
	case <-ctx.Done():
		return false
	}
}

// slotClosed drops the room of a closed slot and closes its sockets.
func (h *Hub) slotClosed(id slots.ID, _ string) {
	h.mu.Lock()
	rm := h.rooms[id]
	delete(h.rooms, id)
	var cs []*conn
	if rm != nil {
		for i := range rm.side {
			delete(h.resumes, rm.side[i].resume)
			if c := rm.side[i].c; c != nil {
				cs = append(cs, c)
			}
		}
	}
	h.mu.Unlock()
	for _, c := range cs {
		h.async(func() { c.shutdown(websocket.StatusNormalClosure, "slot_closed", "") })
	}
}
