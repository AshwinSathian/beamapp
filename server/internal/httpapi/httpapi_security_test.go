package httpapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"beamapp/server/internal/slots"
	"beamapp/server/internal/testutil"
	"beamapp/server/internal/turn"
	"beamapp/spec"
)

// Q39: the hub accepts any Origin, so the router must refuse these before the upgrade.
func TestWSRejectsBadOrigins(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	srv := httptest.NewServer(a.h)
	defer srv.Close()
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws"
	for name, hdr := range map[string]http.Header{
		"sibling subdomain": {"Origin": {"https://yt.ashwinsathian.com"}},
		"missing":           {},
		"vite in prod":      {"Origin": {"http://localhost:5173"}},
		"cross-site fetch":  {"Origin": {origin}, "Sec-Fetch-Site": {"same-site"}},
	} {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		_, resp, err := websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: hdr})
		cancel()
		if err == nil || resp == nil || resp.StatusCode != 403 {
			t.Fatalf("%s: err=%v resp=%v", name, err, resp)
		}
	}
}

type closingMinter struct {
	fakeMinter
	mu      sync.Mutex
	onMint  func()
	revoked []string
}

func (m *closingMinter) Mint(ctx context.Context, ttl time.Duration) ([]turn.ICEServer, string, error) {
	s, u, err := m.fakeMinter.Mint(ctx, ttl)
	m.onMint()
	return s, u, err
}
func (m *closingMinter) Revoke(_ context.Context, u string) error {
	m.mu.Lock()
	m.revoked = append(m.revoked, u)
	m.mu.Unlock()
	return nil
}

// Q41: a slot that closes while the credential is being minted gets no credential and its mint is revoked.
func TestTurnRevokedWhenSlotClosedDuringMint(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	cm := &closingMinter{}
	a.d.Turn = turn.NewService(cm, a.clock)
	a.h = NewRouter(a.d)
	id, stok := a.newSlot()
	expect(t, a.do("POST", "/api/slots/"+id+"/claim", "", nil), 200, "")
	raw, _ := base64.RawURLEncoding.DecodeString(id)
	cm.onMint = func() { a.d.Store.Close(slots.ID(raw), "test") }
	b, _ := json.Marshal(map[string]string{"slotId": id, "role": "s", "token": stok})
	r := a.do("POST", "/api/turn", string(b), nil)
	expect(t, r, 503, "relay_disabled")
	if strings.Contains(r.raw, "credential") {
		t.Fatalf("credential leaked: %s", r.raw)
	}
	cm.mu.Lock()
	defer cm.mu.Unlock()
	if len(cm.revoked) != 1 || cm.revoked[0] != "u" {
		t.Fatalf("revoked %v", cm.revoked)
	}
}

func TestTurnRateLimit(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	var last res
	for i := 0; i <= spec.P.Rate.TurnPerMinPerIP; i++ {
		last = a.do("POST", "/api/turn", `{"slotId":"AAAAAAAAAAAAAAAAAAAAAA","role":"s","token":"AAAAAAAAAAAAAAAAAAAAAA"}`, nil)
	}
	expect(t, last, 429, "rate_limited")
}

func TestJSONHeadersAndMethodRouting(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	r := a.do("GET", "/api/nope", "", nil)
	if r.hdr.Get("Content-Type") != "application/json" || r.hdr.Get("Cache-Control") != "no-store" {
		t.Fatalf("headers %v", r.hdr)
	}
	for _, p := range [][2]string{{"POST", "/healthz"}, {"POST", "/ws"}, {"PUT", "/api/slots"}, {"GET", "/api/turn"}, {"GET", "/api/slots/AAAAAAAAAAAAAAAAAAAAAA/claim"}} {
		r := a.do(p[0], p[1], "", nil)
		expect(t, r, 405, "method_not_allowed")
		if r.hdr.Get("Allow") == "" || r.hdr.Get("Content-Type") != "application/json" {
			t.Fatalf("%v: headers %v", p, r.hdr)
		}
	}
	if r := a.do("GET", "/healthz", "", nil); r.hdr.Get("Cache-Control") != "no-store" {
		t.Fatalf("healthz headers %v", r.hdr)
	}
	// static still gets non-API paths
	if r := a.do("GET", "/assets/x.js", "", nil); r.raw != "static" {
		t.Fatalf("static %q", r.raw)
	}
}
