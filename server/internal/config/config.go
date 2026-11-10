// Package config loads /usr/local/etc/beamapp/config.json (server.md 5).
package config

import (
	"errors"
	"time"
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
func Load(path string) (Config, error) { panic("not implemented: SRV-CONFIG") }

// DrainTimeout is server.drainMs, or DrainMs when Dev is true and DrainMs > 0.
func (c Config) DrainTimeout() time.Duration { panic("not implemented: SRV-CONFIG") }

// SetOwnerHash replaces ownerHash in the file at path atomically (temp file in the same directory, fsync,
// rename), keeping every other field, mode 0600 and the original file's owner and group (it is normally
// run with sudo against a file owned by _beamapp, so the temp file must be chowned before the rename).
func SetOwnerHash(path, phc string) error { panic("not implemented: SRV-CONFIG") }
