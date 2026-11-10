// Package turn mints Cloudflare TURN credentials on demand, caps how many, and revokes them when a slot
// closes (server.md 1, ADR on TURN-on-demand).
package turn

import (
	"context"
	"errors"
	"net/http"
	"time"

	"beamapp/server/internal/clock"
	"beamapp/server/internal/slots"
)

// BaseURL is the Cloudflare Realtime API root. Tests reach a fake through http.Client.Transport.
const BaseURL = "https://rtc.live.cloudflare.com"

// RequestTimeout bounds every call to Cloudflare.
const RequestTimeout = 5 * time.Second

var (
	ErrDisabled = errors.New("relay disabled") // kill switch on, daily cap hit, or no key configured
	ErrSlotCap  = errors.New("TURN credential cap reached for this peer")
	ErrDailyCap = errors.New("daily TURN credential cap reached")
	ErrUpstream = errors.New("cloudflare TURN API error")
)

type ICEServer struct {
	URLs       []string `json:"urls"`
	Username   string   `json:"username,omitempty"`
	Credential string   `json:"credential,omitempty"`
}

type Minter interface {
	// Mint returns ICE servers and the TURN username (needed to revoke).
	Mint(ctx context.Context, ttl time.Duration) ([]ICEServer, string, error)
	Revoke(ctx context.Context, username string) error
}

// NewCloudflare calls
//
//	POST {BaseURL}/v1/turn/keys/{keyID}/credentials/generate-ice-servers
//	  Authorization: Bearer {apiToken}; Content-Type: application/json; body {"ttl": <whole seconds>}
//	  expects 201 {"iceServers":[{"urls":[...],"username":"...","credential":"..."}, ...]}
//	POST {BaseURL}/v1/turn/keys/{keyID}/credentials/{username}/revoke  -> expects 204
//
// It drops every URL whose port is 53 (browsers block it) and any server left with no URLs, applies
// RequestTimeout to each call, and returns ErrUpstream (wrapped) on any non-expected status.
func NewCloudflare(keyID, apiToken string, hc *http.Client) Minter {
	panic("not implemented: SRV-TURN")
}

// Service enforces the caps in params.turn and the kill switch.
type Service struct{ clock clock.Clock }

// NewService: m may be nil (no key configured), in which case ForSlot always returns ErrDisabled.
func NewService(m Minter, c clock.Clock) *Service { panic("not implemented: SRV-TURN") }

// ForSlot mints credentials with TTL turn.credentialTtlSec for (id, role).
// ErrDisabled when the kill switch is on or m is nil; ErrSlotCap after turn.maxMintsPerPeerPerSlot for that
// (id, role); ErrDailyCap when turn.dailyMintCap mints already happened in the current UTC day, which also
// turns the kill switch on until the next UTC midnight (then it turns itself off).
func (s *Service) ForSlot(ctx context.Context, id slots.ID, role slots.Role) ([]ICEServer, error) {
	panic("not implemented: SRV-TURN")
}

// RevokeSlot revokes every username minted for the slot. Errors are counted, not returned.
func (s *Service) RevokeSlot(ctx context.Context, id slots.ID) { panic("not implemented: SRV-TURN") }

// SetKillSwitch turns minting off (true) or on (false) until changed again.
func (s *Service) SetKillSwitch(on bool) { panic("not implemented: SRV-TURN") }
