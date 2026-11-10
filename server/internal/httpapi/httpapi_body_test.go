package httpapi

import (
	"strings"
	"testing"

	"beamapp/server/internal/testutil"
)

func TestReadJSONLimitsAndTrailingData(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	pad := `{"passphrase":"x"}` + strings.Repeat(" ", MaxBody)
	expect(t, a.do("POST", "/api/login", pad, nil), 413, "too_large")
	expect(t, a.do("POST", "/api/login", `{} {}`, nil), 400, "bad_request")
	expect(t, a.do("POST", "/api/login", `{"passphrase":"x"}garbage`, nil), 400, "bad_request")
}

func TestAPIRootNotFoundJSONAndNosniff(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	r := a.do("GET", "/api", "", nil)
	expect(t, r, 404, "not_found")
	if r.hdr.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("missing nosniff: %v", r.hdr)
	}
}

func TestGarbageInviteIs401EvenWhenDraining(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	expect(t, a.do("POST", "/api/slots", "", map[string]string{"Authorization": "Invite AAAAAAAAAAAAAAAAAAAAAA"}), 401, "unauthorized")
}
