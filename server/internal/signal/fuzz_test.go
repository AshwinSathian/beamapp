package signal

import "testing"

// FuzzEnvelope: the parser never panics, and anything it accepts has a known type.
func FuzzEnvelope(f *testing.F) {
	for _, s := range []string{
		`{"t":"join","slot":"AAAAAAAAAAAAAAAAAAAAAA","role":"s","tok":"AAAAAAAAAAAAAAAAAAAAAA","proto":1,"build":"x"}`,
		`{"t":"rejoin","resume":"AAAAAAAAAAA","proto":1}`, `{"t":"msg","d":"abc"}`, `{"t":"bye","reason":"done"}`,
		`{"t":"ping"}`, `{"t":"msg","d":null}`, `[]`, `{`, ``,
	} {
		f.Add([]byte(s))
	}
	f.Fuzz(func(t *testing.T, b []byte) {
		e, err := parseEnvelope(b)
		if err != nil {
			return
		}
		switch e.T {
		case "join", "rejoin", "msg", "active", "bye", "ping":
		default:
			t.Fatalf("accepted unknown type %q", e.T)
		}
	})
}
