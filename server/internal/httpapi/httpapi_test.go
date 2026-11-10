package httpapi

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"beamapp/server/internal/auth"
	"beamapp/server/internal/clock"
	"beamapp/server/internal/config"
	"beamapp/server/internal/metrics"
	"beamapp/server/internal/signal"
	"beamapp/server/internal/slots"
	"beamapp/server/internal/testutil"
	"beamapp/server/internal/turn"
	"beamapp/spec"
)

const origin = "https://beam.ashwinsathian.com"

// e2eHash is the argon2id hash of "correct horse battery staple" (testdata/e2e/config.json).
const e2eHash = "$argon2id$v=19$m=65536,t=3,p=1$YmVhbWFwcC1lMmUtc2FsdA$wz8XGps2yd0WraC2Lrvi7xivM3oSd0YRy88knygqMBk"

type fakeMinter struct{ n int }

func (f *fakeMinter) Mint(context.Context, time.Duration) ([]turn.ICEServer, string, error) {
	f.n++
	return []turn.ICEServer{{URLs: []string{"turns:turn.cloudflare.com:443?transport=tcp"}, Username: "u", Credential: "c"}}, "u", nil
}
func (f *fakeMinter) Revoke(context.Context, string) error { return nil }

type app struct {
	t     *testing.T
	h     http.Handler
	clock *clock.Fake
	d     Deps
	ip    int
}

func newApp(t *testing.T) *app {
	t.Helper()
	c := clock.NewFake(testutil.T0)
	st := slots.New(c, testutil.Rand(3))
	m := metrics.New()
	d := Deps{
		Config:   config.Config{Listen: "127.0.0.1:8792", Origin: origin, OwnerHash: e2eHash},
		Clock:    c,
		Store:    st,
		Sessions: auth.NewSessions(c),
		Invites:  auth.NewInvites(c),
		Throttle: auth.NewLoginThrottle(c),
		Turn:     turn.NewService(&fakeMinter{}, c),
		Hub:      signal.NewHub(st, c, m),
		Metrics:  m,
		Static: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, "static")
		}),
	}
	return &app{t: t, h: NewRouter(d), clock: c, d: d}
}

type res struct {
	code int
	body map[string]any
	raw  string
	hdr  http.Header
}

// do sends a request from clientIP (via cloudflared: loopback + CF-Connecting-IP) with a same-origin Origin.
func (a *app) do(method, path, body string, hdr map[string]string) res {
	a.t.Helper()
	var rd io.Reader
	if body != "" {
		rd = strings.NewReader(body)
	}
	r := httptest.NewRequest(method, path, rd)
	r.RemoteAddr = "127.0.0.1:50000"
	r.Header.Set("CF-Connecting-IP", "203.0.113.10")
	r.Header.Set("Origin", origin)
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	for k, v := range hdr {
		if v == "" {
			r.Header.Del(k)
		} else {
			r.Header.Set(k, v)
		}
	}
	rec := httptest.NewRecorder()
	a.h.ServeHTTP(rec, r)
	out := res{code: rec.Code, raw: rec.Body.String(), hdr: rec.Header()}
	_ = json.Unmarshal(rec.Body.Bytes(), &out.body)
	return out
}

func (a *app) login() string {
	a.t.Helper()
	r := a.do("POST", "/api/login", `{"passphrase":"correct horse battery staple"}`, nil)
	if r.code != 204 {
		a.t.Fatalf("login %d %s", r.code, r.raw)
	}
	for _, c := range (&http.Response{Header: r.hdr}).Cookies() {
		if c.Name == "__Host-s" {
			return c.Name + "=" + c.Value
		}
	}
	a.t.Fatalf("no session cookie in %v", r.hdr)
	return ""
}

func expect(t *testing.T, r res, code int, errCode string) {
	t.Helper()
	if r.code != code {
		t.Fatalf("status %d, want %d (%s)", r.code, code, r.raw)
	}
	if errCode != "" && r.body["error"] != errCode {
		t.Fatalf("error %v, want %q", r.body["error"], errCode)
	}
}

func TestHealthzAndStatic(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	r := a.do("GET", "/healthz", "", nil)
	if r.code != 200 || strings.TrimSpace(r.raw) != "ok" {
		t.Fatalf("healthz %d %q", r.code, r.raw)
	}
	if r := a.do("GET", "/r/abc", "", nil); r.raw != "static" {
		t.Fatalf("static fallthrough %q", r.raw)
	}
	expect(t, a.do("GET", "/api/nope", "", nil), 404, "not_found")
	expect(t, a.do("GET", "/api/slots", "", nil), 405, "method_not_allowed")
}

func TestLoginLogoutSession(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	expect(t, a.do("GET", "/api/session", "", nil), 401, "no_session")
	expect(t, a.do("POST", "/api/login", `{"passphrase":"wrong"}`, nil), 401, "bad_credentials")
	expect(t, a.do("POST", "/api/login", `not json`, nil), 400, "bad_request")
	cookie := a.login()
	r := a.do("GET", "/api/session", "", map[string]string{"Cookie": cookie})
	if r.code != 200 || r.body["owner"] != true {
		t.Fatalf("session %d %s", r.code, r.raw)
	}
	r = a.do("POST", "/api/logout", "", map[string]string{"Cookie": cookie})
	expect(t, r, 204, "")
	if !strings.Contains(r.hdr.Get("Set-Cookie"), "Max-Age=0") && !strings.Contains(r.hdr.Get("Set-Cookie"), "Max-Age=-1") {
		t.Fatalf("logout must clear the cookie: %q", r.hdr.Get("Set-Cookie"))
	}
	expect(t, a.do("GET", "/api/session", "", map[string]string{"Cookie": cookie}), 401, "no_session")
}

func TestLoginWithoutOwnerHashAlwaysFails(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	a.d.Config.OwnerHash = ""
	a.h = NewRouter(a.d)
	expect(t, a.do("POST", "/api/login", `{"passphrase":""}`, nil), 401, "bad_credentials")
}

func TestLoginThrottled(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	for i := 0; i < spec.P.Rate.LoginFailuresPer15MinPerIP; i++ {
		expect(t, a.do("POST", "/api/login", `{"passphrase":"nope"}`, nil), 401, "bad_credentials")
	}
	expect(t, a.do("POST", "/api/login", `{"passphrase":"correct horse battery staple"}`, nil), 429, "rate_limited")
}

func TestGuard(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	expect(t, a.do("POST", "/api/login", `{"passphrase":"x"}`, map[string]string{"Origin": "https://yt.ashwinsathian.com", "Sec-Fetch-Site": "same-site"}), 403, "bad_origin")
	expect(t, a.do("POST", "/api/slots/AAAAAAAAAAAAAAAAAAAAAA/claim", "", map[string]string{"Origin": ""}), 403, "bad_origin")
}

func TestCreateSlotOwner(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	expect(t, a.do("POST", "/api/slots", "", nil), 401, "unauthorized")
	cookie := a.login()
	r := a.do("POST", "/api/slots", "", map[string]string{"Cookie": cookie})
	expect(t, r, 201, "")
	for _, k := range []string{"slotId", "senderToken"} {
		s, _ := r.body[k].(string)
		if b, err := base64.RawURLEncoding.DecodeString(s); err != nil || len(b) != 16 {
			t.Fatalf("%s = %q, want base64url of 16 bytes", k, s)
		}
	}
	if _, err := time.Parse(time.RFC3339, r.body["expiresAt"].(string)); err != nil {
		t.Fatalf("expiresAt %v", r.body["expiresAt"])
	}
}

func TestCreateSlotInvite(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	cookie := a.login()
	inv := a.do("POST", "/api/invites", `{"label":"Priya"}`, map[string]string{"Cookie": cookie})
	expect(t, inv, 201, "")
	tok := inv.body["token"].(string)
	expect(t, a.do("POST", "/api/slots", "", map[string]string{"Authorization": "Invite " + tok}), 201, "")
	expect(t, a.do("POST", "/api/slots", "", map[string]string{"Authorization": "Invite " + tok}), 403, "invite_used")
	expect(t, a.do("POST", "/api/slots", "", map[string]string{"Authorization": "Invite AAAAAAAAAAAAAAAAAAAAAA"}), 401, "unauthorized")
	expect(t, a.do("POST", "/api/slots", "", map[string]string{"Authorization": "Bearer " + tok}), 401, "unauthorized")
	inv2 := a.do("POST", "/api/invites", `{}`, map[string]string{"Cookie": cookie})
	a.clock.Advance(time.Duration(spec.P.Auth.InviteTTLMs)*time.Millisecond + time.Second)
	expect(t, a.do("POST", "/api/slots", "", map[string]string{"Authorization": "Invite " + inv2.body["token"].(string)}), 403, "invite_expired")
}

func TestInvitesRoutes(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	expect(t, a.do("POST", "/api/invites", `{}`, nil), 401, "unauthorized")
	expect(t, a.do("GET", "/api/invites", "", nil), 401, "unauthorized")
	cookie := a.login()
	expect(t, a.do("POST", "/api/invites", `{"label":"`+strings.Repeat("x", 61)+`"}`, map[string]string{"Cookie": cookie}), 400, "bad_request")
	created := a.do("POST", "/api/invites", `{"label":"Sam"}`, map[string]string{"Cookie": cookie})
	expect(t, created, 201, "")
	id := created.body["inviteId"].(string)
	list := a.do("GET", "/api/invites", "", map[string]string{"Cookie": cookie})
	expect(t, list, 200, "")
	if strings.Contains(list.raw, created.body["token"].(string)) || !strings.Contains(list.raw, `"label":"Sam"`) {
		t.Fatalf("list %s must show labels and never tokens", list.raw)
	}
	expect(t, a.do("DELETE", "/api/invites/"+id, "", map[string]string{"Cookie": cookie}), 204, "")
	expect(t, a.do("DELETE", "/api/invites/"+id, "", map[string]string{"Cookie": cookie}), 404, "not_found")
}

func (a *app) newSlot(cookie string) (id, stok string) {
	a.t.Helper()
	r := a.do("POST", "/api/slots", "", map[string]string{"Cookie": cookie})
	if r.code != 201 {
		a.t.Fatalf("create %d %s", r.code, r.raw)
	}
	return r.body["slotId"].(string), r.body["senderToken"].(string)
}

func TestClaim(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	cookie := a.login()
	id, _ := a.newSlot(cookie)
	r := a.do("POST", "/api/slots/"+id+"/claim", "", nil)
	expect(t, r, 200, "")
	if b, err := base64.RawURLEncoding.DecodeString(r.body["receiverToken"].(string)); err != nil || len(b) != 16 {
		t.Fatalf("receiverToken %v", r.body)
	}
	expect(t, a.do("POST", "/api/slots/"+id+"/claim", "", nil), 409, "already_claimed")
	expect(t, a.do("POST", "/api/slots/AAAAAAAAAAAAAAAAAAAAAA/claim", "", nil), 404, "slot_not_found")
	expect(t, a.do("POST", "/api/slots/not-base64!/claim", "", nil), 404, "slot_not_found")
	id2, _ := a.newSlot(cookie)
	a.clock.Advance(time.Duration(spec.P.Slot.CreatedTtlMs)*time.Millisecond + time.Second)
	expect(t, a.do("POST", "/api/slots/"+id2+"/claim", "", nil), 410, "slot_expired")
}

func TestTurnRoute(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	cookie := a.login()
	id, stok := a.newSlot(cookie)
	body := func(role, tok string) string {
		b, _ := json.Marshal(map[string]string{"slotId": id, "role": role, "token": tok})
		return string(b)
	}
	expect(t, a.do("POST", "/api/turn", body("s", stok), nil), 409, "not_paired")
	claim := a.do("POST", "/api/slots/"+id+"/claim", "", nil)
	rtok := claim.body["receiverToken"].(string)
	expect(t, a.do("POST", "/api/turn", body("s", rtok), nil), 403, "bad_token")
	r := a.do("POST", "/api/turn", body("s", stok), nil)
	expect(t, r, 200, "")
	if r.body["ttl"] != float64(spec.P.Turn.CredentialTTLSec) || len(r.body["iceServers"].([]any)) == 0 {
		t.Fatalf("turn body %s", r.raw)
	}
	expect(t, a.do("POST", "/api/turn", body("s", stok), nil), 200, "")
	expect(t, a.do("POST", "/api/turn", body("s", stok), nil), 429, "slot_cap")
	expect(t, a.do("POST", "/api/turn", body("r", rtok), nil), 200, "")
	a.d.Turn.SetKillSwitch(true)
	expect(t, a.do("POST", "/api/turn", body("r", rtok), nil), 503, "relay_disabled")
}

func TestCreateCaps(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	cookie := a.login()
	for i := 0; i < spec.P.Slot.PerIPMax; i++ {
		a.newSlot(cookie)
	}
	expect(t, a.do("POST", "/api/slots", "", map[string]string{"Cookie": cookie}), 429, "too_many_slots")
}

func TestCreateRateLimit(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	cookie := a.login()
	var last res
	for i := 0; i <= spec.P.Rate.CreatePerMinPerIP; i++ {
		last = a.do("POST", "/api/slots", "", map[string]string{"Cookie": cookie})
		if last.code == 201 {
			// free the per-IP place so only the rate limit can refuse
			id, _ := base64.RawURLEncoding.DecodeString(last.body["slotId"].(string))
			var sid slots.ID
			copy(sid[:], id)
			a.d.Store.Close(sid, "test")
		}
	}
	expect(t, last, 429, "rate_limited")
}

func TestClaimRateLimit(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	var last res
	for i := 0; i <= spec.P.Rate.ClaimJoinPerMinPerIP; i++ {
		last = a.do("POST", "/api/slots/AAAAAAAAAAAAAAAAAAAAAA/claim", "", nil)
	}
	expect(t, last, 429, "rate_limited")
	other := a.do("POST", "/api/slots/AAAAAAAAAAAAAAAAAAAAAA/claim", "", map[string]string{"CF-Connecting-IP": "198.51.100.200"})
	expect(t, other, 404, "slot_not_found")
}

func TestBodyLimit(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	big := `{"passphrase":"` + strings.Repeat("x", MaxBody) + `"}`
	expect(t, a.do("POST", "/api/login", big, nil), 413, "too_large")
}

func TestWSOriginCheck(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	srv := httptest.NewServer(a.h)
	defer srv.Close()
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws"
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, resp, err := websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {"https://evil.example"}}})
	if err == nil || resp == nil || resp.StatusCode != 403 {
		t.Fatalf("cross-origin /ws: err=%v resp=%v", err, resp)
	}
	c, _, err := websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {origin}}})
	if err != nil {
		t.Fatalf("same-origin /ws refused: %v", err)
	}
	_ = c.CloseNow()
}

func TestTurnDailyCapIs503(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	for i := 0; i < spec.P.Turn.DailyMintCap; i++ {
		if _, err := a.d.Turn.ForSlot(context.Background(), slots.ID{byte(i), byte(i >> 8), 0xdc}, slots.Sender); err != nil {
			t.Fatalf("mint %d: %v", i, err)
		}
	}
	cookie := a.login()
	id, stok := a.newSlot(cookie)
	expect(t, a.do("POST", "/api/slots/"+id+"/claim", "", nil), 200, "")
	b, _ := json.Marshal(map[string]string{"slotId": id, "role": "s", "token": stok})
	expect(t, a.do("POST", "/api/turn", string(b), nil), 503, "relay_disabled")
}

func TestCreateSlotWhileDraining(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	cookie := a.login()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() { defer close(done); a.d.Hub.Drain(ctx) }()
	t.Cleanup(func() { cancel(); <-done })
	testutil.Eventually(t, time.Second, "hub draining", a.d.Hub.Draining)
	expect(t, a.do("POST", "/api/slots", "", map[string]string{"Cookie": cookie}), 503, "capacity")
}

func TestLogsCarryNoSecrets(t *testing.T) {
	defer testutil.Recover(t)
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(prev) })

	a := newApp(t)
	a.do("POST", "/api/login", `{"passphrase":"wrong passphrase here"}`, nil)
	cookie := a.login()
	inv := a.do("POST", "/api/invites", `{"label":"Priya"}`, map[string]string{"Cookie": cookie})
	invTok := inv.body["token"].(string)
	created := a.do("POST", "/api/slots", "", map[string]string{"Authorization": "Invite " + invTok})
	id, stok := created.body["slotId"].(string), created.body["senderToken"].(string)
	claim := a.do("POST", "/api/slots/"+id+"/claim", "", nil)
	rtok := claim.body["receiverToken"].(string)
	b, _ := json.Marshal(map[string]string{"slotId": id, "role": "r", "token": stok})
	a.do("POST", "/api/turn", string(b), nil) // wrong token: logged as a failure

	logs := buf.String()
	for name, secret := range map[string]string{
		"invite token": invTok, "sender token": stok, "receiver token": rtok, "full slot id": id,
		"session cookie": strings.TrimPrefix(cookie, "__Host-s="), "passphrase": "wrong passphrase here",
		"client ip": "203.0.113.10", "loopback ip": "127.0.0.1", "turn credential": `"credential"`,
	} {
		if strings.Contains(logs, secret) {
			t.Errorf("logs contain the %s", name)
		}
	}
}
