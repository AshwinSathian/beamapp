package httpapi

import (
	"strings"
	"testing"

	"beamapp/server/internal/testutil"
)

func TestReadJSONLimitsAndTrailingData(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	pad := `{"role":"s"}` + strings.Repeat(" ", MaxBody)
	expect(t, a.do("POST", "/api/turn", pad, nil), 413, "too_large")
	expect(t, a.do("POST", "/api/turn", `{} {}`, nil), 400, "bad_request")
	expect(t, a.do("POST", "/api/turn", `{"role":"s"}garbage`, nil), 400, "bad_request")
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

// ADR-0013: an Authorization header from an old client is ignored, not refused.
func TestAuthorizationHeaderIgnored(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	expect(t, a.do("POST", "/api/slots", "", map[string]string{"Authorization": "Invite AAAAAAAAAAAAAAAAAAAAAA"}), 201, "")
}
