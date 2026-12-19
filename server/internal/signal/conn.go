package signal

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
	"golang.org/x/time/rate"

	"beamapp/server/internal/metrics"
	"beamapp/server/internal/ratelimit"
	"beamapp/server/internal/slots"
	"beamapp/spec"
)

// maxD is the longest accepted msg.d (protocol.md 2: 12 KiB).
const maxD = 12 * 1024

type side struct {
	c       *conn
	pending [][]byte  // frames waiting for this role to attach
	resume  string    // outstanding single-use resume token
	exp     time.Time // resume expiry; meaningful only while c == nil
	active  bool
	bye     bool
}

type room struct {
	side    [2]side // [0] sender, [1] receiver
	relayed int     // bytes of d forwarded or queued over the slot's life (signalling.maxBytesPerSlot)
}

type ref struct {
	id   slots.ID
	role slots.Role
}

func idx(r slots.Role) int {
	if r == slots.Receiver {
		return 1
	}
	return 0
}

type conn struct {
	h       *Hub
	ws      *websocket.Conn
	ctx     context.Context
	cancel  context.CancelFunc
	out     chan []byte // capacity queuePerSlot, drained by the writer goroutine
	once    sync.Once
	wg      sync.WaitGroup
	ip      string // ClientIP, for the pre-join cap
	net48   string // IPv6 /48 of ip ("" for IPv4), for the aggregate pre-join cap
	rawMu   sync.Mutex
	raw     net.Conn      // the hijacked TCP conn, set by hijackRW
	pre     bool          // in Hub.preq; guarded by Hub.mu
	evicted bool          // chosen by the pre-join eviction; guarded by Hub.mu
	msgs    *rate.Limiter // messages after join (signalling.maxMsgsPerSec); read loop only

	// set once by attach, before the writer starts
	id   slots.ID
	role slots.Role
}

// frame encodes v without HTML escaping, so a relayed d is not inflated (<, > and & stay one byte each).
func frame(v any) []byte {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
	return bytes.TrimSuffix(buf.Bytes(), []byte("\n"))
}

type kv = map[string]any

func errFrame(code string) []byte { return frame(kv{"t": "err", "code": code}) }

// trySend never blocks; false means c's queue is full.
func (c *conn) trySend(b []byte) bool {
	select {
	case c.out <- b:
		return true
	default:
		return false
	}
}

func (c *conn) write(b []byte) error {
	ctx, cancel := context.WithTimeout(c.ctx, c.h.writeTimeout)
	defer cancel()
	return c.ws.Write(ctx, websocket.MessageText, b)
}

// shutdown optionally sends {"t":"err"}, closes with code and stops the connection. Safe from any goroutine.
func (c *conn) shutdown(code websocket.StatusCode, reason, errCode string) {
	c.once.Do(func() {
		if errCode != "" {
			_ = c.write(errFrame(errCode))
		}
		_ = c.ws.Close(code, reason)
		c.cancel()
	})
}

// abort cancels the connection context and drops the TCP connection under the library. CloseNow does not
// abort a Close in flight (coder/websocket v1.8.15) and cancel only aborts a Read or Write on c.ctx, so
// closing the raw conn is the only thing that always unblocks a handshake wait.
func (c *conn) abort() {
	c.cancel()
	c.rawMu.Lock()
	if c.raw != nil {
		_ = c.raw.Close()
	}
	c.rawMu.Unlock()
}

// hijackRW records the net.Conn that websocket.Accept hijacks. http.ResponseController also works through
// middleware wrappers that implement Unwrap.
type hijackRW struct {
	http.ResponseWriter
	c *conn
}

func (w hijackRW) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	nc, brw, err := http.NewResponseController(w.ResponseWriter).Hijack()
	if err == nil {
		w.c.rawMu.Lock()
		w.c.raw = nc
		w.c.rawMu.Unlock()
	}
	return nc, brw, err
}

// shutdownWithin is shutdown with every step bounded by d: the optional err frame gets d to be written, the
// close handshake gets d, then the TCP connection is dropped (abort). Safe from any goroutine; returns with no
// goroutine left behind. If another shutdown already holds c.once this blocks behind it; callers that need a
// hard bound arm time.AfterFunc(d, c.abort) around the call (Drain does).
func (c *conn) shutdownWithin(code websocket.StatusCode, reason, errCode string, d time.Duration) {
	c.once.Do(func() {
		if errCode != "" {
			ctx, cancel := context.WithTimeout(c.ctx, d)
			_ = c.ws.Write(ctx, websocket.MessageText, errFrame(errCode))
			cancel()
		}
		done := make(chan struct{})
		go func() { _ = c.ws.Close(code, reason); close(done) }()
		select {
		case <-done:
		case <-time.After(d):
			c.abort()
			<-done
		}
		c.cancel()
	})
}

func (c *conn) writer() {
	defer c.wg.Done()
	for {
		select {
		case b := <-c.out:
			if c.write(b) != nil {
				_ = c.ws.CloseNow()
				c.cancel()
				return
			}
		case <-c.ctx.Done():
			return
		}
	}
}

func (c *conn) pinger() {
	defer c.wg.Done()
	t := time.NewTicker(c.h.pingEvery)
	defer t.Stop()
	for {
		select {
		case <-t.C:
			ctx, cancel := context.WithTimeout(c.ctx, c.h.pongTimeout)
			err := c.ws.Ping(ctx)
			cancel()
			if err != nil && c.ctx.Err() == nil {
				_ = c.ws.CloseNow()
				c.cancel()
				return
			}
		case <-c.ctx.Done():
			return
		}
	}
}

func short(id slots.ID) string { return base64.RawURLEncoding.EncodeToString(id[:])[:4] }

func (h *Hub) reject(c *conn, code websocket.StatusCode, errCode string) {
	h.metrics.Inc(metrics.WSRejected)
	slog.Info("ws_reject", "event", "ws_reject", "reason", errCode)
	if code == CloseRateLimit {
		c.shutdownWithin(code, errCode, errCode, rejectGrace) // fd-exhaustion route: do not hold the fd for 5 s
		return
	}
	c.shutdown(code, errCode, errCode)
}

// ServeHTTP upgrades and runs one connection: first message must be join or rejoin; then msg, active, bye
// and ping as in protocol.md 2. Every successful join or rejoin replies {"t":"joined","peer":bool,"resume":...}
// with a fresh single-use resume token (8 random bytes, base64url) valid signalling.resumeTokenTtlMs after
// this connection ends.
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// The origin check happens in httpapi before this handler (server.md 1), with the dev origin set.
	ctx, cancel := context.WithCancel(context.Background())
	c := &conn{h: h, ctx: ctx, cancel: cancel, out: make(chan []byte, spec.P.Signalling.QueuePerSlot)}
	ws, err := websocket.Accept(hijackRW{w, c}, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		cancel()
		return
	}
	c.ws = ws
	ws.SetReadLimit(int64(spec.P.Signalling.MaxMessageBytes))
	// Every upgrade costs one limiter token, joined or not (server.md 6; security.md T16), so idle sockets
	// cannot be opened for free.
	c.ip = ratelimit.ClientIP(r)
	c.net48 = net48(c.ip)
	allowed := h.limiter.Allow(c.ip)
	// Draining is checked and the socket registered under one lock: Drain can never wait on a socket that
	// arrived after it started (security.md T18).
	h.mu.Lock()
	switch {
	case h.draining.Load():
		h.mu.Unlock()
		c.shutdown(CloseRestart, "restart", "")
		return
	case !allowed || h.preIP[c.ip] >= maxPreJoinPerIP:
		h.mu.Unlock()
		h.reject(c, CloseRateLimit, "rate_limited")
		return
	}
	// At the cap the oldest pre-join socket makes room, so idle sockets can never lock out a newcomer.
	// The same holds per IPv6 /48: the oldest pre-join socket of that /48 makes room. The per-IP cap above
	// stays a reject.
	var victims []*conn
	evict := func(v *conn) {
		v.evicted = true
		h.preDone(v)
		victims = append(victims, v)
	}
	if c.net48 != "" && h.preNet[c.net48] >= maxPreJoinPerNet48 {
		for _, v := range h.preq {
			if v.net48 == c.net48 {
				evict(v)
				break
			}
		}
	}
	if len(h.preq) >= maxPreJoin {
		evict(h.preq[0])
	}
	h.conns[c] = struct{}{}
	c.pre = true
	h.preq = append(h.preq, c)
	h.preIP[c.ip]++
	if c.net48 != "" {
		h.preNet[c.net48]++
	}
	h.mu.Unlock()
	for _, victim := range victims {
		h.async(func() {
			h.metrics.Inc(metrics.WSRejected)
			victim.shutdownWithin(CloseRateLimit, "rate_limited", "rate_limited", rejectGrace)
		})
	}
	c.wg.Add(1)
	go c.pinger()
	defer func() {
		cancel()
		_ = ws.CloseNow()
		c.wg.Wait()
		h.mu.Lock()
		h.preDone(c) // every exit path, panics included
		h.mu.Unlock()
		h.detach(c) // no-op unless c is still attached; also covers a failed "joined" write
		h.remove(c)
	}()

	if !h.handshake(c) {
		return
	}
	c.wg.Add(1)
	go c.writer()
	h.readLoop(c)
}

// handshake reads the first message and attaches. It returns false after closing the socket.
func (h *Hub) handshake(c *conn) bool {
	// A socket that never sends join is dropped after one write timeout (no dedicated parameter exists).
	rctx, rcancel := context.WithTimeout(c.ctx, h.writeTimeout)
	typ, data, err := c.ws.Read(rctx)
	rcancel()
	// Leaving the pre-join set and reading the eviction flag are one step: after it, the pre-join eviction can
	// no longer pick c, and a c it already picked never attaches (it would lose its resume token and "joined").
	h.mu.Lock()
	evicted := c.evicted
	h.preDone(c)
	h.mu.Unlock()
	if evicted {
		// The eviction's own shutdown may still be queued; run it here (sync.Once) so the err frame is written
		// before ServeHTTP's deferred CloseNow.
		c.shutdownWithin(CloseRateLimit, "rate_limited", "rate_limited", rejectGrace)
		return false
	}
	if err != nil {
		return false
	}
	e, perr := parseEnvelope(data)
	if typ != websocket.MessageText || perr != nil || (e.T != "join" && e.T != "rejoin") {
		h.reject(c, ClosePolicy, "bad_message")
		return false
	}
	if h.draining.Load() {
		c.shutdown(CloseRestart, "restart", "")
		return false
	}
	if e.Proto < spec.P.Protocol.MinAcceptedVersion || e.Proto > spec.P.Protocol.Version {
		h.reject(c, CloseProto, "proto_unsupported")
		return false
	}
	id, role, resume := e.slotID, slots.Role(e.Role), ""
	if e.T == "join" {
		if _, err := h.store.Authenticate(id, role, e.tok); err != nil {
			code, name := ClosePolicy, "bad_token"
			switch {
			case errors.Is(err, slots.ErrNotFound):
				code, name = CloseNoSlot, "slot_not_found"
			case errors.Is(err, slots.ErrExpired):
				code, name = CloseNoSlot, "slot_expired"
			case !errors.Is(err, slots.ErrBadToken):
				name = "bad_message"
			}
			h.reject(c, websocket.StatusCode(code), name)
			return false
		}
	} else {
		resume = e.Resume
	}
	res := h.attach(c, id, role, resume)
	if res.errCode != "" {
		h.reject(c, res.code, res.errCode)
		return false
	}
	// The slot may have closed between the checks above and the attach; do not keep a room for it.
	serr := error(nil)
	if e.T == "join" && role == slots.Sender {
		serr = h.store.SenderJoined(c.id)
	} else {
		_, serr = h.store.Get(c.id)
	}
	if res.old != nil {
		old := res.old
		h.async(func() { old.shutdown(websocket.StatusNormalClosure, "replaced", "") })
	}
	if serr != nil {
		h.reject(c, CloseNoSlot, "slot_expired") // before slotClosed, which would close c with 1000 first
		h.slotClosed(c.id, "")
		return false
	}
	h.kill(res.full)
	h.metrics.Inc(metrics.WSJoined)
	slog.Info("ws_join", "event", "ws_join", "slot", short(c.id))
	// Written before the writer starts, so "joined" always precedes queued messages.
	if c.write(frame(kv{"t": "joined", "peer": res.peer, "resume": res.resume})) != nil {
		return false
	}
	return true
}

type attachResult struct {
	errCode string
	code    websocket.StatusCode
	peer    bool
	resume  string
	old     *conn
	full    []*conn // slow peers to close with queue_full, after the lock is released
}

// attach binds c to (id, role), or to the slot behind a valid resume token when resume is non-empty.
func (h *Hub) attach(c *conn, id slots.ID, role slots.Role, resume string) attachResult {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.draining.Load() {
		return attachResult{errCode: "restart", code: CloseRestart}
	}
	if c.evicted {
		return attachResult{errCode: "rate_limited", code: CloseRateLimit}
	}
	if resume != "" {
		rf, ok := h.resumes[resume]
		var sd *side
		if ok {
			if rm := h.rooms[rf.id]; rm != nil {
				sd = &rm.side[idx(rf.role)]
			}
		}
		// Valid while the old socket is still attached, or within the TTL after it ended.
		if sd == nil || sd.resume != resume || (sd.c == nil && !h.clock.Now().Before(sd.exp)) {
			delete(h.resumes, resume)
			return attachResult{errCode: "bad_token", code: ClosePolicy}
		}
		id, role = rf.id, rf.role
	}
	rm := h.rooms[id]
	if rm == nil {
		rm = &room{}
		h.rooms[id] = rm
	}
	sd, other := &rm.side[idx(role)], &rm.side[1-idx(role)]
	if resume == "" && sd.c != nil {
		return attachResult{errCode: "role_taken", code: CloseRoleTaken}
	}
	var tok [8]byte
	_, _ = rand.Read(tok[:])
	delete(h.resumes, sd.resume)
	sd.resume = base64.RawURLEncoding.EncodeToString(tok[:])
	h.resumes[sd.resume] = ref{id, role}
	old := sd.c
	sd.c, sd.exp = c, time.Time{}
	h.store.Unattended(id, false)
	c.id, c.role = id, role
	var full []*conn
	if old == nil && other.c != nil && !other.c.trySend(frame(kv{"t": "peer", "state": "present"})) {
		full = append(full, other.c)
	}
	salvage(sd, old, spec.P.Signalling.QueuePerSlot)
	for _, b := range sd.pending {
		c.trySend(b)
	}
	sd.pending = nil
	return attachResult{peer: other.c != nil, resume: sd.resume, old: old, full: full}
}

// salvage moves frames old never wrote back to the side's pending queue (until it holds max), so a resume
// still delivers them. Whatever does not fit is discarded, not left in old.out: old's writer may then only
// send frames that precede the salvaged ones, never one that follows them (that would show as a gap and
// then a replay after resume). A frame the writer already took is lost with the socket (resume covers that).
// Caller holds h.mu.
func salvage(sd *side, old *conn, max int) {
	for old != nil {
		select {
		case b := <-old.out:
			if len(sd.pending) < max {
				sd.pending = append(sd.pending, b)
			}
		default:
			return
		}
	}
}

// dropLocked ends the attachment of side i: its unwritten frames return to pending, the resume clock starts
// and the other peer is told. Slow peers to close are appended to full. At most keep frames are salvaged.
// Caller holds h.mu.
func (h *Hub) dropLocked(rm *room, i int, full *[]*conn, keep int) {
	sd, other := &rm.side[i], &rm.side[1-i]
	id := sd.c.id // callers drop an attached side
	salvage(sd, sd.c, keep)
	sd.c = nil
	sd.exp = h.clock.Now().Add(time.Duration(spec.P.Signalling.ResumeTokenTtlMs) * time.Millisecond)
	if other.c == nil {
		h.store.Unattended(id, true)
	}
	if other.c != nil && !other.c.trySend(frame(kv{"t": "peer", "state": "gone"})) {
		*full = append(*full, other.c)
	}
}

// detach marks c's side gone (unless a rejoin already replaced it) and starts the resume clock.
func (h *Hub) detach(c *conn) {
	var full []*conn
	h.mu.Lock()
	if rm := h.rooms[c.id]; rm != nil && rm.side[idx(c.role)].c == c {
		h.dropLocked(rm, idx(c.role), &full, spec.P.Signalling.QueuePerSlot)
	}
	h.mu.Unlock()
	h.kill(full)
}

// kill closes slow peers (full queue) with 1008 queue_full. Must be called without h.mu.
func (h *Hub) kill(cs []*conn) {
	for _, c := range cs {
		h.async(func() { h.metrics.Inc(metrics.WSRejected); c.shutdown(ClosePolicy, "queue_full", "queue_full") })
	}
}

func (h *Hub) remove(c *conn) {
	h.mu.Lock()
	delete(h.conns, c)
	h.signalEmpty()
	h.mu.Unlock()
}

func (h *Hub) readLoop(c *conn) {
	// Bursts of twice the rate: a client flushes its queued ICE candidates at once on joined (server.md 6).
	c.msgs = rate.NewLimiter(rate.Limit(h.msgsPerSec), 2*h.msgsPerSec)
	for {
		typ, data, err := c.ws.Read(c.ctx)
		if err != nil {
			return
		}
		if !c.msgs.Allow() {
			h.reject(c, CloseRateLimit, "rate_limited")
			return
		}
		e, perr := parseEnvelope(data)
		if typ != websocket.MessageText || perr != nil || e.T == "join" || e.T == "rejoin" {
			h.reject(c, ClosePolicy, "bad_message")
			return
		}
		h.store.Touch(c.id)
		switch e.T {
		case "ping":
			if !c.trySend(frame(kv{"t": "pong"})) {
				h.reject(c, ClosePolicy, "queue_full")
				return
			}
		case "msg":
			if len(*e.D) > maxD {
				h.reject(c, ClosePolicy, "too_large")
				return
			}
			if code := h.forward(c, frame(kv{"t": "msg", "d": *e.D}), len(*e.D)); code != "" {
				h.reject(c, ClosePolicy, code)
				return
			}
		case "active":
			if h.flag(c, func(s *side) { s.active = true }, func(s *side) bool { return s.active }) {
				_ = h.store.MarkActive(c.id)
			}
		case "bye":
			if h.flag(c, func(s *side) { s.bye = true }, func(s *side) bool { return s.bye }) || h.unclaimed(c) {
				h.store.Close(c.id, "bye")
			}
		}
	}
}

// forward delivers b to the other peer, or queues it (up to queuePerSlot) while that peer is absent. A peer
// whose own queue is full is the slow reader: it is dropped (its backlog returns to pending) and closed
// with queue_full, then b is queued like for an absent peer. n is the length of d, counted against the slot's
// relay budget. It returns the error code to close c with, or "".
func (h *Hub) forward(c *conn, b []byte, n int) string {
	var full []*conn
	code := h.forwardLocked(c, b, n, &full)
	h.kill(full)
	return code
}

func (h *Hub) forwardLocked(c *conn, b []byte, n int, full *[]*conn) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	rm := h.rooms[c.id]
	if rm == nil {
		return "queue_full"
	}
	if rm.side[idx(c.role)].c != c {
		return "" // replaced socket: it is being closed, its messages are ignored
	}
	if rm.relayed += n; rm.relayed > h.relayBudget {
		return "too_large"
	}
	i := 1 - idx(c.role)
	other := &rm.side[i]
	if other.c != nil {
		if other.c.trySend(b) {
			return ""
		}
		*full = append(*full, other.c)
		// One slot is kept free so b always fits and only the slow reader is closed.
		h.dropLocked(rm, i, full, spec.P.Signalling.QueuePerSlot-1)
	}
	if len(other.pending) >= spec.P.Signalling.QueuePerSlot {
		return "queue_full"
	}
	other.pending = append(other.pending, b)
	return ""
}

// flag sets c's flag and reports whether both sides now have it.
// unclaimed reports whether c is the sender of a slot nobody has claimed: nobody else can use it, so its bye
// closes it at once instead of holding one of the address's slot.perIpMax places until the TTL (ADR-0013).
func (h *Hub) unclaimed(c *conn) bool {
	if c.role != slots.Sender {
		return false
	}
	sl, err := h.store.Get(c.id)
	return err == nil && (sl.State == slots.Created || sl.State == slots.Waiting)
}

func (h *Hub) flag(c *conn, set func(*side), get func(*side) bool) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	rm := h.rooms[c.id]
	if rm == nil || rm.side[idx(c.role)].c != c {
		return false
	}
	set(&rm.side[idx(c.role)])
	return get(&rm.side[0]) && get(&rm.side[1])
}
