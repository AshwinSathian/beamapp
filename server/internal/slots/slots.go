// Package slots owns slot lifecycle: creation, claim, authentication, TTLs and closing (server.md 1).
// Pure: time comes from clock.Clock, randomness from the io.Reader given to New.
package slots

import (
	"crypto/subtle"
	"errors"
	"io"
	"sync"
	"time"

	"beamapp/server/internal/clock"
	"beamapp/spec"
)

type State string

const (
	Created State = "created"
	Waiting State = "waiting"
	Paired  State = "paired"
	Active  State = "active"
	Closed  State = "closed"
)

type Role string

const (
	Sender   Role = "s"
	Receiver Role = "r"
)

type ID [16]byte
type Token [16]byte

// Slot is a snapshot; the store owns the real one.
type Slot struct {
	ID        ID
	State     State
	CreatedAt time.Time
	ClaimedAt time.Time // zero until claimed
	Guest     bool      // created through an invite
	InviteID  string
}

var (
	ErrNotFound       = errors.New("slot not found")
	ErrExpired        = errors.New("slot expired")
	ErrAlreadyClaimed = errors.New("slot already claimed")
	ErrBadToken       = errors.New("bad slot token")
	ErrLimit          = errors.New("global slot limit reached")
	ErrIPLimit        = errors.New("per-IP slot limit reached")
	ErrBadState       = errors.New("transition not allowed from current state")
)

// TombstoneFor is how long a closed slot keeps answering ErrExpired before it is forgotten (ErrNotFound).
const TombstoneFor = 10 * time.Minute

// slot is the real record. Fields are guarded by mu.
type slot struct {
	mu        sync.Mutex
	snap      Slot
	ip        string
	senderTok Token
	recvTok   Token
	claimed   bool
	lastTouch time.Time // paired-idle timer base
	alone     time.Time // when the last signalling socket of the slot went away; zero while one is attached
	closedAt  time.Time // zero while open
}

type closeEvent struct {
	id     ID
	reason string
}

// Store holds every slot. Safe for concurrent use.
// Lock order: slot.mu, then cmu. Neither is ever held while taking mu (the map lock) except mu alone.
type Store struct {
	clock clock.Clock

	rmu sync.Mutex // guards rnd
	rnd io.Reader

	mu    sync.RWMutex // guards slots
	slots map[ID]*slot

	cmu   sync.Mutex // guards the open counters
	open  int
	perIP map[string]int

	hmu   sync.Mutex // guards hooks
	hooks []func(id ID, reason string)
}

func New(c clock.Clock, rnd io.Reader) *Store {
	return &Store{clock: c, rnd: rnd, slots: map[ID]*slot{}, perIP: map[string]int{}}
}

func (s *Store) random(b []byte) error {
	s.rmu.Lock()
	defer s.rmu.Unlock()
	_, err := io.ReadFull(s.rnd, b)
	return err
}

func msec(n int64) time.Duration { return time.Duration(n) * time.Millisecond }

// expiry returns the close reason if sl (open, mu held) is past a deadline, else "".
// A state timer counts as "ttl"; only the creation-based cap is "hard_cap" (server.md 1 transitions).
func (sl *slot) expiry(now time.Time) string {
	var dl time.Time
	switch sl.snap.State {
	case Created:
		dl = sl.snap.CreatedAt.Add(msec(spec.P.Slot.CreatedTtlMs))
	case Waiting:
		dl = sl.snap.CreatedAt.Add(msec(spec.P.Slot.WaitingTtlMs))
	case Paired:
		dl = sl.lastTouch.Add(msec(spec.P.Slot.PairedIdleMs))
	case Active:
		if !sl.alone.IsZero() {
			dl = sl.alone.Add(msec(spec.P.Slot.UnattendedActiveMs))
		}
	}
	if !dl.IsZero() && now.After(dl) {
		return "ttl"
	}
	if now.After(sl.snap.CreatedAt.Add(msec(spec.P.Slot.HardCapMs))) {
		return "hard_cap"
	}
	return ""
}

// closeLocked closes an open slot (mu held) and frees its counters.
func (s *Store) closeLocked(sl *slot, now time.Time) {
	sl.snap.State = Closed
	sl.closedAt = now
	s.cmu.Lock()
	s.open--
	if s.perIP[sl.ip]--; s.perIP[sl.ip] <= 0 {
		delete(s.perIP, sl.ip)
	}
	s.cmu.Unlock()
}

// lockOpen finds the slot and locks it. If it is closed (or just expired) it unlocks and returns the error.
// On success the caller owns sl.mu.
func (s *Store) lockOpen(id ID) (*slot, error) {
	s.mu.RLock()
	sl := s.slots[id]
	s.mu.RUnlock()
	if sl == nil {
		return nil, ErrNotFound
	}
	sl.mu.Lock()
	now := s.clock.Now()
	if sl.snap.State == Closed {
		defer sl.mu.Unlock()
		if now.Sub(sl.closedAt) >= TombstoneFor {
			return nil, ErrNotFound
		}
		return nil, ErrExpired
	}
	if r := sl.expiry(now); r != "" {
		s.closeLocked(sl, now)
		sl.mu.Unlock()
		s.fire(closeEvent{id, r})
		return nil, ErrExpired
	}
	return sl, nil
}

func (s *Store) fire(evs ...closeEvent) {
	if len(evs) == 0 {
		return
	}
	s.hmu.Lock()
	hooks := append([]func(ID, string){}, s.hooks...)
	s.hmu.Unlock()
	for _, e := range evs {
		for _, h := range hooks {
			h(e.id, e.reason)
		}
	}
}

// Create makes a slot in state Created and returns the sender token.
// ErrLimit at slot.globalMax open slots; ErrIPLimit at slot.perIpMax open slots for ip.
func (s *Store) Create(ip string, guest bool, inviteID string) (Slot, Token, error) {
	var id ID
	var tok Token
	if err := s.random(id[:]); err != nil {
		return Slot{}, Token{}, err
	}
	if err := s.random(tok[:]); err != nil {
		return Slot{}, Token{}, err
	}
	s.cmu.Lock()
	if s.open >= spec.P.Slot.GlobalMax {
		s.cmu.Unlock()
		return Slot{}, Token{}, ErrLimit
	}
	if s.perIP[ip] >= spec.P.Slot.PerIPMax {
		s.cmu.Unlock()
		return Slot{}, Token{}, ErrIPLimit
	}
	s.open++
	s.perIP[ip]++
	s.cmu.Unlock()

	now := s.clock.Now()
	sl := &slot{ip: ip, senderTok: tok, lastTouch: now,
		snap: Slot{ID: id, State: Created, CreatedAt: now, Guest: guest, InviteID: inviteID}}
	s.mu.Lock()
	s.slots[id] = sl
	s.mu.Unlock()
	return sl.snap, tok, nil
}

// CanCreate reports, without reserving anything, the error Create would return for ip right now (ErrLimit,
// ErrIPLimit) or nil. SRV-HTTP asks before redeeming an invite so a refusal does not burn it (Q41).
func (s *Store) CanCreate(ip string) error {
	s.cmu.Lock()
	defer s.cmu.Unlock()
	switch {
	case s.open >= spec.P.Slot.GlobalMax:
		return ErrLimit
	case s.perIP[ip] >= spec.P.Slot.PerIPMax:
		return ErrIPLimit
	}
	return nil
}

// Claim moves Created or Waiting to Paired and returns the receiver token. Compare-and-swap: exactly one
// caller wins; the rest get ErrAlreadyClaimed. A slot past its TTL (swept or not) returns ErrExpired.
func (s *Store) Claim(id ID) (Token, error) {
	sl, err := s.lockOpen(id)
	if err != nil {
		return Token{}, err
	}
	defer sl.mu.Unlock()
	if sl.claimed {
		return Token{}, ErrAlreadyClaimed
	}
	var tok Token
	if err := s.random(tok[:]); err != nil {
		return Token{}, err
	}
	now := s.clock.Now()
	sl.recvTok, sl.claimed = tok, true
	sl.snap.State, sl.snap.ClaimedAt, sl.lastTouch = Paired, now, now
	return tok, nil
}

// Authenticate checks a role token in constant time. ErrBadToken for a wrong token or an unclaimed receiver.
func (s *Store) Authenticate(id ID, role Role, tok Token) (Slot, error) {
	sl, err := s.lockOpen(id)
	if err != nil {
		return Slot{}, err
	}
	defer sl.mu.Unlock()
	want, ok := sl.senderTok, true
	switch role {
	case Sender:
	case Receiver:
		want, ok = sl.recvTok, sl.claimed
	default:
		ok = false
	}
	if subtle.ConstantTimeCompare(want[:], tok[:]) != 1 || !ok {
		return Slot{}, ErrBadToken
	}
	return sl.snap, nil
}

// SenderJoined moves Created to Waiting. In Paired or Active it is a no-op returning nil.
func (s *Store) SenderJoined(id ID) error {
	sl, err := s.lockOpen(id)
	if err != nil {
		return err
	}
	defer sl.mu.Unlock()
	if sl.snap.State == Created {
		sl.snap.State = Waiting
	}
	return nil
}

// MarkActive moves Paired to Active. The hub calls it once both peers have sent "active".
// Any other state returns ErrBadState and changes nothing.
func (s *Store) MarkActive(id ID) error {
	sl, err := s.lockOpen(id)
	if err != nil {
		return err
	}
	defer sl.mu.Unlock()
	if sl.snap.State != Paired {
		return ErrBadState
	}
	sl.snap.State = Active
	return nil
}

// Touch resets the paired-idle timer.
func (s *Store) Touch(id ID) {
	sl, err := s.lockOpen(id)
	if err != nil {
		return
	}
	defer sl.mu.Unlock()
	sl.lastTouch = s.clock.Now()
}

// Unattended records whether no signalling socket is attached to the slot. An Active slot unattended for
// slot.unattendedActiveMs closes with reason "ttl" (server.md 1), so tabs left without a bye cannot hold slots
// until the hard cap. The window is long because a close revokes TURN: a relayed transfer must outlive a tunnel
// outage that takes both signalling sockets down. The hub calls this under its own lock, so it never checks expiry or fires hooks.
func (s *Store) Unattended(id ID, yes bool) {
	s.mu.RLock()
	sl := s.slots[id]
	s.mu.RUnlock()
	if sl == nil {
		return
	}
	sl.mu.Lock()
	defer sl.mu.Unlock()
	switch {
	case sl.snap.State == Closed:
	case !yes:
		sl.alone = time.Time{}
	case sl.alone.IsZero():
		sl.alone = s.clock.Now()
	}
}

// Close closes an open slot (idempotent) and fires OnClose hooks once.
func (s *Store) Close(id ID, reason string) {
	s.mu.RLock()
	sl := s.slots[id]
	s.mu.RUnlock()
	if sl == nil {
		return
	}
	sl.mu.Lock()
	if sl.snap.State == Closed {
		sl.mu.Unlock()
		return
	}
	s.closeLocked(sl, s.clock.Now())
	sl.mu.Unlock()
	s.fire(closeEvent{id, reason})
}

// Get returns a snapshot. Closed slots return ErrExpired during the tombstone period, then ErrNotFound.
func (s *Store) Get(id ID) (Slot, error) {
	sl, err := s.lockOpen(id)
	if err != nil {
		return Slot{}, err
	}
	defer sl.mu.Unlock()
	return sl.snap, nil
}

// Sweep closes every slot whose TTL or hard cap has passed (reason "ttl" or "hard_cap"), forgets tombstones
// older than TombstoneFor, and returns the ids it closed.
func (s *Store) Sweep() []ID {
	s.mu.RLock()
	all := make([]*slot, 0, len(s.slots))
	for _, sl := range s.slots {
		all = append(all, sl)
	}
	s.mu.RUnlock()

	now := s.clock.Now()
	var evs []closeEvent
	var forget []ID
	for _, sl := range all {
		sl.mu.Lock()
		if sl.snap.State == Closed {
			if now.Sub(sl.closedAt) >= TombstoneFor {
				forget = append(forget, sl.snap.ID)
			}
		} else if r := sl.expiry(now); r != "" {
			s.closeLocked(sl, now)
			evs = append(evs, closeEvent{sl.snap.ID, r})
		}
		sl.mu.Unlock()
	}
	if len(forget) > 0 {
		s.mu.Lock()
		for _, id := range forget {
			delete(s.slots, id)
		}
		s.mu.Unlock()
	}
	s.fire(evs...)
	ids := make([]ID, len(evs))
	for i, e := range evs {
		ids[i] = e.id
	}
	return ids
}

// OnClose registers a hook called once per closed slot, outside the store lock.
func (s *Store) OnClose(fn func(id ID, reason string)) {
	s.hmu.Lock()
	s.hooks = append(s.hooks, fn)
	s.hmu.Unlock()
}
