package signal

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"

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

type room struct{ side [2]side } // [0] sender, [1] receiver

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
	h      *Hub
	ws     *websocket.Conn
	ctx    context.Context
	cancel context.CancelFunc
	out    chan []byte // capacity queuePerSlot, drained by the writer goroutine
	once   sync.Once
	wg     sync.WaitGroup

	// set once by attach, before the writer starts
	id   slots.ID
	role slots.Role
}

func frame(v any) []byte { b, _ := json.Marshal(v); return b }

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
	c.shutdown(code, errCode, errCode)
}

// ServeHTTP upgrades and runs one connection: first message must be join or rejoin; then msg, active, bye
// and ping as in protocol.md 2. Every successful join or rejoin replies {"t":"joined","peer":bool,"resume":...}
// with a fresh single-use resume token (8 random bytes, base64url) valid signalling.resumeTokenTtlMs after
// this connection ends.
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// The origin check happens in httpapi before this handler (server.md 1), with the dev origin set.
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	ws.SetReadLimit(int64(spec.P.Signalling.MaxMessageBytes))
	ctx, cancel := context.WithCancel(context.Background())
	c := &conn{h: h, ws: ws, ctx: ctx, cancel: cancel, out: make(chan []byte, spec.P.Signalling.QueuePerSlot)}
	h.mu.Lock()
	h.conns[c] = struct{}{}
	h.mu.Unlock()
	c.wg.Add(1)
	go c.pinger()
	defer func() {
		cancel()
		_ = ws.CloseNow()
		c.wg.Wait()
		h.remove(c)
	}()

	if !h.handshake(c, ratelimit.ClientIP(r)) {
		return
	}
	c.wg.Add(1)
	go c.writer()
	h.readLoop(c)
	h.detach(c)
}

// handshake reads the first message and attaches. It returns false after closing the socket.
func (h *Hub) handshake(c *conn, ip string) bool {
	// A socket that never sends join is dropped after one write timeout (no dedicated parameter exists).
	rctx, rcancel := context.WithTimeout(c.ctx, h.writeTimeout)
	typ, data, err := c.ws.Read(rctx)
	rcancel()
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
	if !h.limiter.Allow(ip) {
		h.reject(c, CloseRateLimit, "rate_limited")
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
	if serr != nil {
		h.slotClosed(c.id, "")
		h.reject(c, CloseNoSlot, "slot_expired")
		return false
	}
	if res.old != nil {
		go res.old.shutdown(websocket.StatusNormalClosure, "replaced", "")
	}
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
}

// attach binds c to (id, role), or to the slot behind a valid resume token when resume is non-empty.
func (h *Hub) attach(c *conn, id slots.ID, role slots.Role, resume string) attachResult {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.draining.Load() {
		return attachResult{errCode: "restart", code: CloseRestart}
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
	c.id, c.role = id, role
	if old == nil && other.c != nil {
		other.c.trySend(frame(kv{"t": "peer", "state": "present"}))
	}
	for _, b := range sd.pending {
		c.trySend(b)
	}
	sd.pending = nil
	return attachResult{peer: other.c != nil, resume: sd.resume, old: old}
}

// detach marks c's side gone (unless a rejoin already replaced it) and starts the resume clock.
func (h *Hub) detach(c *conn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	rm := h.rooms[c.id]
	if rm == nil {
		return
	}
	sd, other := &rm.side[idx(c.role)], &rm.side[1-idx(c.role)]
	if sd.c != c {
		return
	}
	sd.c = nil
	sd.exp = h.clock.Now().Add(time.Duration(spec.P.Signalling.ResumeTokenTtlMs) * time.Millisecond)
	if other.c != nil {
		other.c.trySend(frame(kv{"t": "peer", "state": "gone"}))
	}
}

func (h *Hub) remove(c *conn) {
	h.mu.Lock()
	delete(h.conns, c)
	if len(h.conns) == 0 && h.empty != nil {
		close(h.empty)
		h.empty = nil
	}
	h.mu.Unlock()
}

func (h *Hub) readLoop(c *conn) {
	for {
		typ, data, err := c.ws.Read(c.ctx)
		if err != nil {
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
			c.trySend(frame(kv{"t": "pong"}))
		case "msg":
			if len(*e.D) > maxD {
				h.reject(c, ClosePolicy, "too_large")
				return
			}
			if !h.forward(c, frame(kv{"t": "msg", "d": *e.D})) {
				h.reject(c, ClosePolicy, "queue_full")
				return
			}
		case "active":
			if h.flag(c, func(s *side) { s.active = true }, func(s *side) bool { return s.active }) {
				_ = h.store.MarkActive(c.id)
			}
		case "bye":
			if h.flag(c, func(s *side) { s.bye = true }, func(s *side) bool { return s.bye }) {
				h.store.Close(c.id, "bye")
			}
		}
	}
}

// forward delivers b to the other peer, or queues it (up to queuePerSlot) while that peer is absent.
func (h *Hub) forward(c *conn, b []byte) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	rm := h.rooms[c.id]
	if rm == nil {
		return false
	}
	other := &rm.side[1-idx(c.role)]
	if other.c != nil {
		return other.c.trySend(b)
	}
	if len(other.pending) >= spec.P.Signalling.QueuePerSlot {
		return false
	}
	other.pending = append(other.pending, b)
	return true
}

// flag sets c's flag and reports whether both sides now have it.
func (h *Hub) flag(c *conn, set func(*side), get func(*side) bool) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	rm := h.rooms[c.id]
	if rm == nil {
		return false
	}
	set(&rm.side[idx(c.role)])
	return get(&rm.side[0]) && get(&rm.side[1])
}
