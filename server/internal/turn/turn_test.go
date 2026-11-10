package turn

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
	"time"

	"beamapp/server/internal/clock"
	"beamapp/server/internal/slots"
	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

// redirect sends every request to the fake server and records what it saw.
type redirect struct {
	target   *url.URL
	mu       sync.Mutex
	seen     []*http.Request
	bodies   []string
	deadline []bool
}

func (r *redirect) RoundTrip(req *http.Request) (*http.Response, error) {
	b, _ := io.ReadAll(req.Body)
	_, hasDeadline := req.Context().Deadline()
	r.mu.Lock()
	r.seen = append(r.seen, req.Clone(context.Background()))
	r.bodies = append(r.bodies, string(b))
	r.deadline = append(r.deadline, hasDeadline)
	r.mu.Unlock()
	out := req.Clone(req.Context())
	out.URL.Scheme, out.URL.Host = r.target.Scheme, r.target.Host
	out.Host = r.target.Host
	out.RequestURI = ""
	out.Body = io.NopCloser(stringsReader(string(b)))
	return http.DefaultTransport.RoundTrip(out)
}

type sr struct {
	s string
	i int
}

func (s *sr) Read(p []byte) (int, error) {
	if s.i >= len(s.s) {
		return 0, io.EOF
	}
	n := copy(p, s.s[s.i:])
	s.i += n
	return n, nil
}
func stringsReader(s string) io.Reader { return &sr{s: s} }

const cfBody = `{"iceServers":[{"urls":["stun:stun.cloudflare.com:3478","stun:stun.cloudflare.com:53"]},
 {"urls":["turn:turn.cloudflare.com:3478?transport=udp","turn:turn.cloudflare.com:53?transport=udp",
 "turns:turn.cloudflare.com:443?transport=tcp"],"username":"user123","credential":"cred456"},
 {"urls":["turn:turn.cloudflare.com:53?transport=tcp"],"username":"user123","credential":"cred456"}]}`

// fake serves a canned upstream response. hang makes the handler wait until the client gives up, which
// exercises deadlines without sleeping on wall time.
func fake(t *testing.T, status int, body string, hang bool) (*http.Client, *redirect) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if hang {
			// Drain the body first: net/http only watches for a client disconnect after the request body is read.
			_, _ = io.Copy(io.Discard, r.Body)
			<-r.Context().Done()
			return
		}
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	u, _ := url.Parse(srv.URL)
	rd := &redirect{target: u}
	return &http.Client{Transport: rd}, rd
}

func TestCloudflareMint(t *testing.T) {
	defer testutil.Recover(t)
	hc, rd := fake(t, 201, cfBody, false)
	m := NewCloudflare("key-1", "tok-xyz", hc)
	servers, user, err := m.Mint(context.Background(), 6*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	req := rd.seen[0]
	if req.Method != "POST" || req.URL.Host != "rtc.live.cloudflare.com" ||
		req.URL.Path != "/v1/turn/keys/key-1/credentials/generate-ice-servers" {
		t.Fatalf("request %s %s", req.Method, req.URL)
	}
	if req.Header.Get("Authorization") != "Bearer tok-xyz" || req.Header.Get("Content-Type") != "application/json" {
		t.Fatalf("headers %v", req.Header)
	}
	var body map[string]any
	if err := json.Unmarshal([]byte(rd.bodies[0]), &body); err != nil || body["ttl"] != float64(21600) {
		t.Fatalf("body %q", rd.bodies[0])
	}
	if !rd.deadline[0] {
		t.Fatal("request must carry a timeout")
	}
	if user != "user123" {
		t.Fatalf("username %q", user)
	}
	if len(servers) != 2 {
		t.Fatalf("servers %+v: the all-port-53 entry must be dropped", servers)
	}
	for _, s := range servers {
		for _, u := range s.URLs {
			if containsPort53(u) {
				t.Fatalf("port 53 URL kept: %s", u)
			}
		}
	}
	if len(servers[1].URLs) != 2 || servers[1].Credential != "cred456" {
		t.Fatalf("turn server %+v", servers[1])
	}
}

func containsPort53(u string) bool {
	for i := 0; i+3 <= len(u); i++ {
		if u[i:i+3] == ":53" && (i+3 == len(u) || u[i+3] == '?') {
			return true
		}
	}
	return false
}

func TestCloudflareErrors(t *testing.T) {
	defer testutil.Recover(t)
	for _, st := range []int{200, 400, 401, 500} {
		hc, _ := fake(t, st, cfBody, false)
		if _, _, err := NewCloudflare("k", "t", hc).Mint(context.Background(), time.Hour); !errors.Is(err, ErrUpstream) {
			t.Errorf("status %d: err %v, want ErrUpstream", st, err)
		}
	}
	hc, _ := fake(t, 201, `{"iceServers":`, false)
	if _, _, err := NewCloudflare("k", "t", hc).Mint(context.Background(), time.Hour); err == nil {
		t.Error("malformed JSON accepted")
	}
	slow, _ := fake(t, 201, cfBody, true)
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, _, err := NewCloudflare("k", "t", slow).Mint(ctx, time.Hour); err == nil {
		t.Error("caller deadline ignored")
	}
	if time.Since(start) > 250*time.Millisecond {
		t.Error("Mint did not return promptly on context deadline")
	}
}

func TestCloudflareRevoke(t *testing.T) {
	defer testutil.Recover(t)
	hc, rd := fake(t, 204, "", false)
	if err := NewCloudflare("key-1", "tok", hc).Revoke(context.Background(), "user123"); err != nil {
		t.Fatal(err)
	}
	if p := rd.seen[0].URL.Path; p != "/v1/turn/keys/key-1/credentials/user123/revoke" || rd.seen[0].Method != "POST" {
		t.Fatalf("revoke %s %s", rd.seen[0].Method, p)
	}
	hc404, _ := fake(t, 404, "", false)
	if err := NewCloudflare("k", "t", hc404).Revoke(context.Background(), "u"); !errors.Is(err, ErrUpstream) {
		t.Fatalf("404 revoke: %v", err)
	}
}

type fakeMinter struct {
	mu      sync.Mutex
	n       int
	ttls    []time.Duration
	revoked []string
}

func (f *fakeMinter) Mint(_ context.Context, ttl time.Duration) ([]ICEServer, string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.n++
	f.ttls = append(f.ttls, ttl)
	u := fmt.Sprintf("u%d", f.n)
	return []ICEServer{{URLs: []string{"turns:turn.cloudflare.com:443?transport=tcp"}, Username: u, Credential: "c"}}, u, nil
}

func (f *fakeMinter) Revoke(_ context.Context, u string) error {
	f.mu.Lock()
	f.revoked = append(f.revoked, u)
	f.mu.Unlock()
	return nil
}

func id(n int) slots.ID { var i slots.ID; i[0], i[1] = byte(n), byte(n>>8); return i }

func TestServicePerPeerCap(t *testing.T) {
	defer testutil.Recover(t)
	fm := &fakeMinter{}
	s := NewService(fm, clock.NewFake(testutil.T0))
	ctx := context.Background()
	for i := 0; i < spec.P.Turn.MaxMintsPerPeerPerSlot; i++ {
		if _, err := s.ForSlot(ctx, id(1), slots.Sender); err != nil {
			t.Fatalf("mint %d: %v", i, err)
		}
	}
	if _, err := s.ForSlot(ctx, id(1), slots.Sender); !errors.Is(err, ErrSlotCap) {
		t.Fatalf("over cap: %v", err)
	}
	if _, err := s.ForSlot(ctx, id(1), slots.Receiver); err != nil {
		t.Fatalf("receiver has its own cap: %v", err)
	}
	if want := time.Duration(spec.P.Turn.CredentialTTLSec) * time.Second; fm.ttls[0] != want {
		t.Fatalf("ttl %v, want %v", fm.ttls[0], want)
	}
}

func TestServiceDailyCapAndMidnight(t *testing.T) {
	defer testutil.Recover(t)
	fm := &fakeMinter{}
	c := clock.NewFake(time.Date(2026, 11, 10, 23, 0, 0, 0, time.UTC))
	s := NewService(fm, c)
	ctx := context.Background()
	limit := spec.P.Turn.DailyMintCap
	for i := 0; i < limit; i++ {
		role := slots.Sender
		if i%2 == 1 {
			role = slots.Receiver
		}
		if _, err := s.ForSlot(ctx, id(i/2), role); err != nil {
			t.Fatalf("mint %d: %v", i, err)
		}
	}
	if _, err := s.ForSlot(ctx, id(9999), slots.Sender); !errors.Is(err, ErrDailyCap) {
		t.Fatalf("over daily cap: %v", err)
	}
	if _, err := s.ForSlot(ctx, id(10000), slots.Sender); !errors.Is(err, ErrDisabled) {
		t.Fatalf("kill switch should now be on: %v", err)
	}
	c.Set(time.Date(2026, 11, 11, 0, 0, 1, 0, time.UTC))
	if _, err := s.ForSlot(ctx, id(10001), slots.Sender); err != nil {
		t.Fatalf("after UTC midnight: %v", err)
	}
}

func TestServiceKillSwitchAndNilMinter(t *testing.T) {
	defer testutil.Recover(t)
	ctx := context.Background()
	s := NewService(&fakeMinter{}, clock.NewFake(testutil.T0))
	s.SetKillSwitch(true)
	if _, err := s.ForSlot(ctx, id(1), slots.Sender); !errors.Is(err, ErrDisabled) {
		t.Fatalf("kill switch: %v", err)
	}
	s.SetKillSwitch(false)
	if _, err := s.ForSlot(ctx, id(1), slots.Sender); err != nil {
		t.Fatalf("after switch off: %v", err)
	}
	if _, err := NewService(nil, clock.NewFake(testutil.T0)).ForSlot(ctx, id(1), slots.Sender); !errors.Is(err, ErrDisabled) {
		t.Fatalf("nil minter: %v", err)
	}
}

func TestRevokeSlot(t *testing.T) {
	defer testutil.Recover(t)
	fm := &fakeMinter{}
	s := NewService(fm, clock.NewFake(testutil.T0))
	ctx := context.Background()
	_, _ = s.ForSlot(ctx, id(1), slots.Sender)
	_, _ = s.ForSlot(ctx, id(1), slots.Receiver)
	_, _ = s.ForSlot(ctx, id(2), slots.Sender)
	s.RevokeSlot(ctx, id(1))
	if len(fm.revoked) != 2 || fm.revoked[0] == "u3" || fm.revoked[1] == "u3" {
		t.Fatalf("revoked %v, want u1 and u2 only", fm.revoked)
	}
	s.RevokeSlot(ctx, id(1))
	if len(fm.revoked) != 2 {
		t.Fatal("RevokeSlot must forget usernames it revoked")
	}
}
