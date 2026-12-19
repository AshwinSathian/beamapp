// Package spec exposes spec/params.json, the single source of truth for protocol values and limits.
package spec

import (
	_ "embed"
	"encoding/json"
)

//go:embed params.json
var paramsJSON []byte

// Params mirrors spec/params.json. A field missing here is a compile-time gap; a field missing in the JSON
// fails the test in params_test.go.
type Params struct {
	Protocol struct {
		Version            int `json:"version"`
		MinAcceptedVersion int `json:"minAcceptedVersion"`
	} `json:"protocol"`
	Frame struct {
		HeaderLen        int `json:"headerLen"`
		TagLen           int `json:"tagLen"`
		ChunkPlaintext   int `json:"chunkPlaintext"`
		MaxMessage       int `json:"maxMessage"`
		CtrlMaxPlaintext int `json:"ctrlMaxPlaintext"`
	} `json:"frame"`
	Signalling struct {
		MaxMessageBytes  int   `json:"maxMessageBytes"`
		QueuePerSlot     int   `json:"queuePerSlot"`
		PingMs           int64 `json:"pingMs"`
		PongTimeoutMs    int64 `json:"pongTimeoutMs"`
		WriteTimeoutMs   int64 `json:"writeTimeoutMs"`
		ResumeTokenTtlMs int64 `json:"resumeTokenTtlMs"`
		MaxMsgsPerSec    int   `json:"maxMsgsPerSec"`
		MaxBytesPerSlot  int   `json:"maxBytesPerSlot"`
	} `json:"signalling"`
	Slot struct {
		CreatedTtlMs       int64 `json:"createdTtlMs"`
		WaitingTtlMs       int64 `json:"waitingTtlMs"`
		PairedIdleMs       int64 `json:"pairedIdleMs"`
		HardCapMs          int64 `json:"hardCapMs"`
		JanitorEveryMs     int64 `json:"janitorEveryMs"`
		GlobalMax          int   `json:"globalMax"`
		PerIPMax           int   `json:"perIpMax"`
		UnattendedActiveMs int64 `json:"unattendedActiveMs"`
	} `json:"slot"`
	Rate struct {
		CreatePerMinPerIP             int   `json:"createPerMinPerIp"`
		ClaimJoinPerMinPerIP          int   `json:"claimJoinPerMinPerIp"`
		LoginFailuresPer15MinPerIP    int   `json:"loginFailuresPer15MinPerIp"`
		LoginGlobalPerHourBeforeDelay int   `json:"loginGlobalPerHourBeforeDelay"`
		LoginGlobalDelayMs            int64 `json:"loginGlobalDelayMs"`
		InviteRedeemPerHourPerIP      int   `json:"inviteRedeemPerHourPerIp"`
		TurnPerMinPerIP               int   `json:"turnPerMinPerIp"`
	} `json:"rate"`
	Turn struct {
		CredentialTTLSec       int `json:"credentialTtlSec"`
		MaxMintsPerPeerPerSlot int `json:"maxMintsPerPeerPerSlot"`
		DailyMintCap           int `json:"dailyMintCap"`
		BillingAlertGBPerMonth int `json:"billingAlertGbPerMonth"`
	} `json:"turn"`
	Auth struct {
		SessionTTLMs    int64  `json:"sessionTtlMs"`
		Argon2MemoryKiB uint32 `json:"argon2MemoryKiB"`
		Argon2Time      uint32 `json:"argon2Time"`
		Argon2Threads   uint8  `json:"argon2Threads"`
		InviteTTLMs     int64  `json:"inviteTtlMs"`
	} `json:"auth"`
	Server struct {
		ReadHeaderTimeoutMs int64 `json:"readHeaderTimeoutMs"`
		DrainMs             int64 `json:"drainMs"`
	} `json:"server"`
}

// P holds the parsed parameters. Server code reads limits only from here.
var P Params

func init() {
	if err := json.Unmarshal(paramsJSON, &P); err != nil {
		panic("spec/params.json: " + err.Error())
	}
}
