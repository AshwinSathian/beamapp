package spec

import (
	"encoding/json"
	"testing"
)

// Every leaf the server reads must be non-zero, so a renamed JSON key cannot silently become 0.
func TestParamsLoadedNonZero(t *testing.T) {
	checks := map[string]int64{
		"protocol.version":           int64(P.Protocol.Version),
		"frame.chunkPlaintext":       int64(P.Frame.ChunkPlaintext),
		"signalling.maxMessageBytes": int64(P.Signalling.MaxMessageBytes),
		"signalling.queuePerSlot":    int64(P.Signalling.QueuePerSlot),
		"signalling.pingMs":          P.Signalling.PingMs,
		"signalling.maxMsgsPerSec":   int64(P.Signalling.MaxMsgsPerSec),
		"signalling.maxBytesPerSlot": int64(P.Signalling.MaxBytesPerSlot),
		"slot.hardCapMs":             P.Slot.HardCapMs,
		"slot.unattendedActiveMs":    P.Slot.UnattendedActiveMs,
		"slot.globalMax":             int64(P.Slot.GlobalMax),
		"slot.perNet48Max":           int64(P.Slot.PerNet48Max),
		"rate.createPerMinPerIp":     int64(P.Rate.CreatePerMinPerIP),
		"rate.turnPerMinPerIp":       int64(P.Rate.TurnPerMinPerIP),
		"turn.credentialTtlSec":      int64(P.Turn.CredentialTTLSec),
		"turn.dailyMintCap":          int64(P.Turn.DailyMintCap),
		"rate.turnPerDayPerIp":       int64(P.Rate.TurnPerDayPerIP),
		"server.drainMs":             P.Server.DrainMs,
	}
	for k, v := range checks {
		if v == 0 {
			t.Errorf("%s is zero: key renamed or missing in params.json", k)
		}
	}
}

// The frame arithmetic is a protocol invariant (protocol.md 4).
func TestFrameArithmetic(t *testing.T) {
	f := P.Frame
	if f.HeaderLen+f.ChunkPlaintext+f.TagLen != f.MaxMessage {
		t.Fatalf("header %d + chunk %d + tag %d != maxMessage %d", f.HeaderLen, f.ChunkPlaintext, f.TagLen, f.MaxMessage)
	}
}

func TestParamsJSONIsValid(t *testing.T) {
	var m map[string]any
	if err := json.Unmarshal(paramsJSON, &m); err != nil {
		t.Fatal(err)
	}
}
