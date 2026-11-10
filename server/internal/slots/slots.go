// Package slots owns slot lifecycle: creation, claim, authentication, TTLs and closing (server.md 1).
// Pure: time comes from clock.Clock, randomness from the io.Reader given to New.
package slots

import (
	"errors"
	"io"
	"time"

	"beamapp/server/internal/clock"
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

// Store holds every slot. Safe for concurrent use.
type Store struct {
	clock clock.Clock
	rnd   io.Reader
}

func New(c clock.Clock, rnd io.Reader) *Store { panic("not implemented: SRV-SLOTS") }

// Create makes a slot in state Created and returns the sender token.
// ErrLimit at slot.globalMax open slots; ErrIPLimit at slot.perIpMax open slots for ip.
func (s *Store) Create(ip string, guest bool, inviteID string) (Slot, Token, error) {
	panic("not implemented: SRV-SLOTS")
}

// Claim moves Created or Waiting to Paired and returns the receiver token. Compare-and-swap: exactly one
// caller wins; the rest get ErrAlreadyClaimed. A slot past its TTL (swept or not) returns ErrExpired.
func (s *Store) Claim(id ID) (Token, error) { panic("not implemented: SRV-SLOTS") }

// Authenticate checks a role token in constant time. ErrBadToken for a wrong token or an unclaimed receiver.
func (s *Store) Authenticate(id ID, role Role, tok Token) (Slot, error) {
	panic("not implemented: SRV-SLOTS")
}

// SenderJoined moves Created to Waiting. In Paired or Active it is a no-op returning nil.
func (s *Store) SenderJoined(id ID) error { panic("not implemented: SRV-SLOTS") }

// MarkActive moves Paired to Active. The hub calls it once both peers have sent "active".
// Any other state returns ErrBadState and changes nothing.
func (s *Store) MarkActive(id ID) error { panic("not implemented: SRV-SLOTS") }

// Touch resets the paired-idle timer.
func (s *Store) Touch(id ID) { panic("not implemented: SRV-SLOTS") }

// Close closes an open slot (idempotent) and fires OnClose hooks once.
func (s *Store) Close(id ID, reason string) { panic("not implemented: SRV-SLOTS") }

// Get returns a snapshot. Closed slots return ErrExpired during the tombstone period, then ErrNotFound.
func (s *Store) Get(id ID) (Slot, error) { panic("not implemented: SRV-SLOTS") }

// Sweep closes every slot whose TTL or hard cap has passed (reason "ttl" or "hard_cap"), forgets tombstones
// older than TombstoneFor, and returns the ids it closed.
func (s *Store) Sweep() []ID { panic("not implemented: SRV-SLOTS") }

// OnClose registers a hook called once per closed slot, outside the store lock.
func (s *Store) OnClose(fn func(id ID, reason string)) { panic("not implemented: SRV-SLOTS") }
