package config

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

func write(t *testing.T, dir, name string, v any, mode os.FileMode) string {
	t.Helper()
	p := filepath.Join(dir, name)
	var b []byte
	if s, ok := v.(string); ok {
		b = []byte(s)
	} else {
		b, _ = json.Marshal(v)
	}
	if err := os.WriteFile(p, b, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(p, mode); err != nil {
		t.Fatal(err)
	}
	return p
}

func base() map[string]any {
	return map[string]any{"origin": "https://beam.ashwinsathian.com", "turn": map[string]any{"enabled": false}}
}

func TestLoadDefaults(t *testing.T) {
	defer testutil.Recover(t)
	p := write(t, t.TempDir(), "config.json", base(), 0o600)
	c, err := Load(p)
	if err != nil {
		t.Fatal(err)
	}
	if c.Listen != DefaultListen || c.MetricsListen != DefaultMetricsListen || c.Dev || c.OwnerHash != "" {
		t.Fatalf("defaults: %+v", c)
	}
}

func TestLoadValidation(t *testing.T) {
	defer testutil.Recover(t)
	cases := []struct {
		name   string
		mutate func(m map[string]any)
		mode   os.FileMode
		want   error
	}{
		{"group readable", func(map[string]any) {}, 0o640, ErrInsecureFile},
		{"world readable", func(map[string]any) {}, 0o604, ErrInsecureFile},
		{"missing origin", func(m map[string]any) { delete(m, "origin") }, 0o600, ErrOriginRequired},
		{"http origin in prod", func(m map[string]any) { m["origin"] = "http://beam.ashwinsathian.com" }, 0o600, ErrOriginRequired},
		{"public listen", func(m map[string]any) { m["listen"] = "0.0.0.0:8791" }, 0o600, ErrListenNotLoopback},
		{"lan listen", func(m map[string]any) { m["listen"] = "192.168.1.5:8791" }, 0o600, ErrListenNotLoopback},
		{"public metrics", func(m map[string]any) { m["metricsListen"] = ":9093" }, 0o600, ErrListenNotLoopback},
		{"turn without key", func(m map[string]any) { m["turn"] = map[string]any{"enabled": true, "apiTokenFile": "/nonexistent"} }, 0o600, ErrTurnConfig},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			defer testutil.Recover(t)
			m := base()
			tc.mutate(m)
			p := write(t, t.TempDir(), "config.json", m, tc.mode)
			if _, err := Load(p); !errors.Is(err, tc.want) {
				t.Fatalf("err = %v, want %v", err, tc.want)
			}
		})
	}
}

func TestDevAllowsLocalhost(t *testing.T) {
	defer testutil.Recover(t)
	m := base()
	m["dev"] = true
	m["origin"] = "http://127.0.0.1:5173"
	m["listen"] = "0.0.0.0:8791"
	if _, err := Load(write(t, t.TempDir(), "c.json", m, 0o600)); err != nil {
		t.Fatalf("dev config rejected: %v", err)
	}
	// Dev skips the file-mode check (checked-in e2e fixtures are 0644).
	if _, err := Load(write(t, t.TempDir(), "c.json", m, 0o644)); err != nil {
		t.Fatalf("dev config with 0644 rejected: %v", err)
	}
	m["origin"] = "http://evil.example"
	if _, err := Load(write(t, t.TempDir(), "c.json", m, 0o600)); !errors.Is(err, ErrOriginRequired) {
		t.Fatalf("dev with non-local http origin: %v", err)
	}
}

func TestTurnToken(t *testing.T) {
	defer testutil.Recover(t)
	dir := t.TempDir()
	tok := write(t, dir, "turn.token", "  secret-token\n", 0o600)
	m := base()
	m["turn"] = map[string]any{"enabled": true, "keyId": "k1", "apiTokenFile": tok}
	c, err := Load(write(t, dir, "config.json", m, 0o600))
	if err != nil {
		t.Fatal(err)
	}
	if c.TurnAPIToken != "secret-token" || c.Turn.KeyID != "k1" {
		t.Fatalf("turn: %+v token %q", c.Turn, c.TurnAPIToken)
	}
	if err := os.Chmod(tok, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(filepath.Join(dir, "config.json")); !errors.Is(err, ErrInsecureFile) {
		t.Fatalf("world-readable token: %v", err)
	}
	if b, _ := json.Marshal(c); strings.Contains(string(b), "secret-token") {
		t.Fatal("token must not serialise")
	}
}

func TestSetOwnerHash(t *testing.T) {
	defer testutil.Recover(t)
	dir := t.TempDir()
	m := base()
	m["listen"] = "127.0.0.1:8791"
	p := write(t, dir, "config.json", m, 0o600)
	phc := "$argon2id$v=19$m=65536,t=3,p=1$c2FsdHNhbHRzYWx0c2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g"
	if err := SetOwnerHash(p, phc); err != nil {
		t.Fatal(err)
	}
	c, err := Load(p)
	if err != nil {
		t.Fatal(err)
	}
	if c.OwnerHash != phc || c.Listen != "127.0.0.1:8791" || c.Origin != "https://beam.ashwinsathian.com" {
		t.Fatalf("after SetOwnerHash: %+v", c)
	}
	st, _ := os.Stat(p)
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", st.Mode().Perm())
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 {
		t.Fatalf("temp files left behind: %v", entries)
	}
}

func TestDrainTimeout(t *testing.T) {
	defer testutil.Recover(t)
	prod := base()
	prod["drainMs"] = 50
	c, err := Load(write(t, t.TempDir(), "config.json", prod, 0o600))
	if err != nil {
		t.Fatal(err)
	}
	if want := time.Duration(spec.P.Server.DrainMs) * time.Millisecond; c.DrainTimeout() != want {
		t.Fatalf("prod drain %v, want %v (drainMs is dev-only)", c.DrainTimeout(), want)
	}
	dev := map[string]any{"origin": "http://127.0.0.1:8792", "dev": true, "drainMs": 50, "turn": map[string]any{"enabled": false}}
	c, err = Load(write(t, t.TempDir(), "config.json", dev, 0o644))
	if err != nil {
		t.Fatal(err)
	}
	if c.DrainTimeout() != 50*time.Millisecond {
		t.Fatalf("dev drain %v, want 50ms", c.DrainTimeout())
	}
}
