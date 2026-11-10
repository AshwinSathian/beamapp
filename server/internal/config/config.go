// Package config loads /usr/local/etc/beamapp/config.json (server.md 5).
package config

import (
	"encoding/json"
	"errors"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"beamapp/spec"
)

// Defaults applied by Load when a field is empty.
const (
	DefaultListen        = "127.0.0.1:8791"
	DefaultMetricsListen = "127.0.0.1:9091"
)

var (
	ErrOriginRequired    = errors.New("config: origin is required (https://..., or http://localhost... in dev)")
	ErrListenNotLoopback = errors.New("config: listen/metricsListen must be a loopback address unless dev is true")
	ErrInsecureFile      = errors.New("config: file is readable by group or other; chmod 600")
	ErrTurnConfig        = errors.New("config: turn.enabled needs keyId and a readable apiTokenFile")
)

type Turn struct {
	Enabled      bool   `json:"enabled"`
	KeyID        string `json:"keyId"`
	APITokenFile string `json:"apiTokenFile"`
}

type Config struct {
	Listen        string `json:"listen"`
	Origin        string `json:"origin"`
	OwnerHash     string `json:"ownerHash"` // empty until `beamapp passwd`; login then always fails
	Turn          Turn   `json:"turn"`
	MetricsListen string `json:"metricsListen"`
	Dev           bool   `json:"dev"`
	DrainMs       int64  `json:"drainMs"` // dev only: overrides server.drainMs (tests and the smoke test); ignored otherwise

	TurnAPIToken string `json:"-"` // read from Turn.APITokenFile, whitespace trimmed
}

// Load reads and validates the config file. Unless Dev, it refuses a config or token file with any group/other
// permission bit, a non-loopback listen address (unless Dev), a missing origin, an origin that is not https
// (unless Dev and the host is localhost or 127.0.0.1), and turn.enabled without keyId and token.
func Load(path string) (Config, error) {
	var c Config
	b, err := os.ReadFile(path)
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(b, &c); err != nil {
		return c, err
	}
	if c.Listen == "" {
		c.Listen = DefaultListen
	}
	if c.MetricsListen == "" {
		c.MetricsListen = DefaultMetricsListen
	}
	if !c.Dev {
		if err := checkMode(path); err != nil {
			return c, err
		}
	}
	u, err := url.Parse(c.Origin)
	if err != nil || u.Host == "" || (u.Scheme != "https" && !(c.Dev && u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1"))) {
		return c, ErrOriginRequired
	}
	if !c.Dev && !(loopback(c.Listen) && loopback(c.MetricsListen)) {
		return c, ErrListenNotLoopback
	}
	if c.Turn.Enabled {
		if c.Turn.KeyID == "" || c.Turn.APITokenFile == "" {
			return c, ErrTurnConfig
		}
		if !c.Dev {
			if _, err := os.Stat(c.Turn.APITokenFile); err != nil {
				return c, ErrTurnConfig
			}
			if err := checkMode(c.Turn.APITokenFile); err != nil {
				return c, err
			}
		}
		tok, err := os.ReadFile(c.Turn.APITokenFile)
		if err != nil {
			return c, ErrTurnConfig
		}
		c.TurnAPIToken = strings.TrimSpace(string(tok))
		if c.TurnAPIToken == "" {
			return c, ErrTurnConfig
		}
	}
	return c, nil
}

func checkMode(path string) error {
	st, err := os.Stat(path)
	if err != nil {
		return err
	}
	if st.Mode().Perm()&0o077 != 0 {
		return ErrInsecureFile
	}
	return nil
}

func loopback(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// DrainTimeout is server.drainMs, or DrainMs when Dev is true and DrainMs > 0.
func (c Config) DrainTimeout() time.Duration {
	if c.Dev && c.DrainMs > 0 {
		return time.Duration(c.DrainMs) * time.Millisecond
	}
	return time.Duration(spec.P.Server.DrainMs) * time.Millisecond
}

// SetOwnerHash replaces ownerHash in the file at path atomically (temp file in the same directory, fsync,
// rename), keeping every other field, mode 0600 and the original file's owner and group (it is normally
// run with sudo against a file owned by _beamapp, so the temp file must be chowned before the rename).
func SetOwnerHash(path, phc string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(b, &m); err != nil {
		return err
	}
	if m == nil {
		m = map[string]json.RawMessage{}
	}
	if m["ownerHash"], err = json.Marshal(phc); err != nil {
		return err
	}
	out, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	st, err := os.Stat(path)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".config-*.tmp")
	if err != nil {
		return err
	}
	tmp := f.Name()
	ok := false
	defer func() {
		if !ok {
			f.Close()
			os.Remove(tmp)
		}
	}()
	if _, err := f.Write(append(out, '\n')); err != nil {
		return err
	}
	if err := f.Chmod(0o600); err != nil {
		return err
	}
	if sys, isUnix := st.Sys().(*syscall.Stat_t); isUnix {
		if err := f.Chown(int(sys.Uid), int(sys.Gid)); err != nil {
			return err
		}
	}
	if err := f.Sync(); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		return err
	}
	ok = true
	return nil
}
