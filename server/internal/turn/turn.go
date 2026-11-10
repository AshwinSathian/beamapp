// Package turn mints Cloudflare TURN credentials on demand, caps how many, and revokes them when a slot
// closes (server.md 1, ADR on TURN-on-demand).
package turn

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"beamapp/server/internal/clock"
	"beamapp/server/internal/slots"
	"beamapp/spec"
)

const (
	blockedPort    = "53"     // browsers refuse STUN/TURN on port 53
	maxResponseLen = 64 << 10 // an ICE server list is a few hundred bytes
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
	if hc == nil {
		hc = http.DefaultClient
	}
	return &cloudflare{keyID: keyID, token: apiToken, hc: hc}
}

type cloudflare struct {
	keyID, token string
	hc           *http.Client
}

// post sends an authenticated POST and returns the body when the status is want. The token and the
// username never appear in errors.
func (c *cloudflare) post(ctx context.Context, tail string, payload []byte, want int) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, RequestTimeout)
	defer cancel()
	u := BaseURL + "/v1/turn/keys/" + url.PathEscape(c.keyID) + "/credentials/" + tail
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(payload))
	if err != nil {
		return nil, fmt.Errorf("%w: build request", ErrUpstream)
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.hc.Do(req)
	if err != nil {
		// err can embed the URL (which holds the username); report only that the call failed.
		return nil, fmt.Errorf("%w: request failed", ErrUpstream)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseLen))
	if err != nil {
		return nil, fmt.Errorf("%w: read body", ErrUpstream)
	}
	if resp.StatusCode != want {
		return nil, fmt.Errorf("%w: status %d", ErrUpstream, resp.StatusCode)
	}
	return b, nil
}

func (c *cloudflare) Mint(ctx context.Context, ttl time.Duration) ([]ICEServer, string, error) {
	payload, _ := json.Marshal(map[string]int64{"ttl": int64(ttl / time.Second)})
	b, err := c.post(ctx, "generate-ice-servers", payload, http.StatusCreated)
	if err != nil {
		return nil, "", err
	}
	var out struct {
		ICEServers []ICEServer `json:"iceServers"`
	}
	if err := json.Unmarshal(b, &out); err != nil {
		return nil, "", fmt.Errorf("%w: bad JSON", ErrUpstream)
	}
	var servers []ICEServer
	var user string
	for _, s := range out.ICEServers {
		var keep []string
		for _, u := range s.URLs {
			if !hasPort53(u) {
				keep = append(keep, u)
			}
		}
		if len(keep) == 0 {
			continue
		}
		s.URLs = keep
		if s.Username != "" {
			user = s.Username
		}
		servers = append(servers, s)
	}
	if user == "" {
		return nil, "", fmt.Errorf("%w: no TURN credentials", ErrUpstream)
	}
	return servers, user, nil
}

func (c *cloudflare) Revoke(ctx context.Context, username string) error {
	_, err := c.post(ctx, url.PathEscape(username)+"/revoke", []byte("{}"), http.StatusNoContent)
	return err
}

// hasPort53 reports whether a stun:/turn:/turns: URL targets port 53 ("turn:host:53?transport=udp").
func hasPort53(u string) bool {
	if i := strings.IndexByte(u, '?'); i >= 0 {
		u = u[:i]
	}
	i := strings.LastIndexByte(u, ':')
	return i >= 0 && u[i+1:] == blockedPort
}

type peerKey struct {
	id   slots.ID
	role slots.Role
}

// Service enforces the caps in params.turn and the kill switch.
type Service struct {
	clock clock.Clock
	m     Minter

	mu        sync.Mutex
	perPeer   map[peerKey]int
	users     map[slots.ID][]string
	day       time.Time // UTC midnight of the day `daily` counts
	daily     int
	manualOff bool
	capUntil  time.Time // kill switch from the daily cap, until this instant

	revokeErrs atomic.Int64
}

// NewService: m may be nil (no key configured), in which case ForSlot always returns ErrDisabled.
func NewService(m Minter, c clock.Clock) *Service {
	return &Service{clock: c, m: m, perPeer: map[peerKey]int{}, users: map[slots.ID][]string{}}
}

// ForSlot mints credentials with TTL turn.credentialTtlSec for (id, role).
// ErrDisabled when the kill switch is on or m is nil; ErrSlotCap after turn.maxMintsPerPeerPerSlot for that
// (id, role); ErrDailyCap when turn.dailyMintCap mints already happened in the current UTC day, which also
// turns the kill switch on until the next UTC midnight (then it turns itself off).
func (s *Service) ForSlot(ctx context.Context, id slots.ID, role slots.Role) ([]ICEServer, error) {
	if s.m == nil {
		return nil, ErrDisabled
	}
	now := s.clock.Now().UTC()
	day := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	k := peerKey{id, role}

	// Reserve both counters before the network call so concurrent requests cannot overshoot a cap.
	s.mu.Lock()
	if !day.Equal(s.day) {
		s.day, s.daily = day, 0
	}
	switch {
	case s.manualOff || now.Before(s.capUntil):
		s.mu.Unlock()
		return nil, ErrDisabled
	case s.perPeer[k] >= spec.P.Turn.MaxMintsPerPeerPerSlot:
		s.mu.Unlock()
		return nil, ErrSlotCap
	case s.daily >= spec.P.Turn.DailyMintCap:
		s.capUntil = day.AddDate(0, 0, 1)
		s.mu.Unlock()
		return nil, ErrDailyCap
	}
	s.perPeer[k]++
	s.daily++
	s.mu.Unlock()

	servers, user, err := s.m.Mint(ctx, time.Duration(spec.P.Turn.CredentialTTLSec)*time.Second)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err != nil {
		s.perPeer[k]--
		if s.day.Equal(day) { // a UTC rollover during the call already reset the counter
			s.daily--
		}
		return nil, err
	}
	s.users[id] = append(s.users[id], user)
	return servers, nil
}

// RevokeSlot revokes every username minted for the slot. Errors are counted, not returned.
func (s *Service) RevokeSlot(ctx context.Context, id slots.ID) {
	s.mu.Lock()
	users := s.users[id]
	delete(s.users, id)
	delete(s.perPeer, peerKey{id, slots.Sender})
	delete(s.perPeer, peerKey{id, slots.Receiver})
	s.mu.Unlock()
	if s.m == nil {
		return
	}
	for _, u := range users {
		if err := s.m.Revoke(ctx, u); err != nil {
			s.revokeErrs.Add(1)
		}
	}
}

// SetKillSwitch turns minting off (true) or on (false) until changed again.
func (s *Service) SetKillSwitch(on bool) {
	s.mu.Lock()
	s.manualOff = on
	if !on {
		s.capUntil = time.Time{}
	}
	s.mu.Unlock()
}
