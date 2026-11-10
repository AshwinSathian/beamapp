package signal

import (
	"encoding/base64"
	"encoding/json"
	"errors"

	"beamapp/server/internal/slots"
)

// envelope is one client message (protocol.md 2). Binary fields are decoded and length-checked by
// parseEnvelope; d is kept as the string the client sent and is never interpreted.
type envelope struct {
	T      string  `json:"t"`
	Slot   string  `json:"slot"`
	Role   string  `json:"role"`
	Tok    string  `json:"tok"`
	Proto  int     `json:"proto"`
	Build  string  `json:"build"`
	Resume string  `json:"resume"`
	D      *string `json:"d"`
	Reason string  `json:"reason"`

	slotID slots.ID
	tok    slots.Token
}

var errBadMessage = errors.New("bad_message")

// maxBuild is the longest accepted "build" string (protocol.md 2 table).
const maxBuild = 64

// parseEnvelope validates the shape of one message. Any failure is bad_message; it never panics.
func parseEnvelope(b []byte) (envelope, error) {
	var e envelope
	if err := json.Unmarshal(b, &e); err != nil {
		return envelope{}, errBadMessage
	}
	switch e.T {
	case "join":
		if (e.Role != string(slots.Sender) && e.Role != string(slots.Receiver)) || len(e.Build) > maxBuild ||
			!b64u(e.Slot, e.slotID[:]) || !b64u(e.Tok, e.tok[:]) {
			return envelope{}, errBadMessage
		}
	case "rejoin":
		var r [8]byte
		if len(e.Build) > maxBuild || !b64u(e.Resume, r[:]) {
			return envelope{}, errBadMessage
		}
	case "msg":
		if e.D == nil {
			return envelope{}, errBadMessage
		}
	case "bye":
		if e.Reason != "done" && e.Reason != "cancel" && e.Reason != "error" {
			return envelope{}, errBadMessage
		}
	case "active", "ping":
	default:
		return envelope{}, errBadMessage
	}
	return e, nil
}

// b64u decodes s (unpadded base64url) into dst, which must be filled exactly.
func b64u(s string, dst []byte) bool {
	if base64.RawURLEncoding.DecodedLen(len(s)) != len(dst) {
		return false
	}
	_, err := base64.RawURLEncoding.Decode(dst, []byte(s))
	return err == nil
}
