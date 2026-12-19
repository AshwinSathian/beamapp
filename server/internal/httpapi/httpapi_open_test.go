package httpapi

import (
	"encoding/json"
	"testing"
	"time"

	"beamapp/server/internal/slots"
	"beamapp/server/internal/testutil"
	"beamapp/spec"
)

// ADR-0013: sending is open. The owner routes are gone and answer like any unknown route.
func TestOwnerRoutesRemoved(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	for _, p := range [][2]string{
		{"POST", "/api/login"}, {"POST", "/api/logout"}, {"GET", "/api/session"},
		{"POST", "/api/invites"}, {"GET", "/api/invites"}, {"DELETE", "/api/invites/x"},
	} {
		expect(t, a.do(p[0], p[1], "", nil), 404, "not_found")
	}
}

// The caps that replace the owner gate still hold for an anonymous sender: per-IP open slots, the create rate,
// and the origin guard.
func TestOpenCreateKeepsLimits(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	for i := 0; i < spec.P.Slot.PerIPMax; i++ {
		a.newSlot()
	}
	expect(t, a.do("POST", "/api/slots", "", nil), 429, "too_many_slots")
	other := map[string]string{"CF-Connecting-IP": "198.51.100.7"}
	expect(t, a.do("POST", "/api/slots", "", other), 201, "")
	expect(t, a.do("POST", "/api/slots", "", map[string]string{"Origin": "https://evil.example", "Sec-Fetch-Site": "cross-site"}), 403, "bad_origin")
}

// rate.turnPerDayPerIp: one address cannot spend the whole turn.dailyMintCap. Only credentials actually handed
// out count: requests refused before minting (unknown slot) spend nothing. The clock moves 7 s per request so the
// per-minute limit never refuses.
func TestTurnPerDayPerIP(t *testing.T) {
	defer testutil.Recover(t)
	a := newApp(t)
	step := func() { a.clock.Advance(7 * time.Second) }
	bogus := `{"slotId":"AAAAAAAAAAAAAAAAAAAAAA","role":"s","token":"AAAAAAAAAAAAAAAAAAAAAA"}`
	for i := 0; i < spec.P.Rate.TurnPerDayPerIP+5; i++ {
		expect(t, a.do("POST", "/api/turn", bogus, nil), 404, "slot_not_found")
		step()
	}
	// mint pairs a fresh slot from hdr's address and mints for both peers until want minted or a refusal.
	mint := func(hdr map[string]string, want int) (minted int, last res) {
		r := a.do("POST", "/api/slots", "", hdr)
		expect(t, r, 201, "")
		id, stok := r.body["slotId"].(string), r.body["senderToken"].(string)
		c := a.do("POST", "/api/slots/"+id+"/claim", "", hdr)
		expect(t, c, 200, "")
		toks := map[string]string{"s": stok, "r": c.body["receiverToken"].(string)}
		for _, role := range []string{"s", "r"} {
			for k := 0; k < spec.P.Turn.MaxMintsPerPeerPerSlot && minted < want; k++ {
				b, _ := json.Marshal(map[string]string{"slotId": id, "role": role, "token": toks[role]})
				last = a.do("POST", "/api/turn", string(b), hdr)
				step()
				if last.code != 200 {
					return minted, last
				}
				minted++
			}
		}
		a.d.Store.Close(mustID(t, id), "test") // frees the per-IP slot place
		return minted, last
	}
	total := 0
	for total < spec.P.Rate.TurnPerDayPerIP {
		n, last := mint(nil, spec.P.Rate.TurnPerDayPerIP-total)
		if n == 0 {
			t.Fatalf("refused after %d mints: %s", total, last.raw)
		}
		total += n
	}
	n, last := mint(nil, 1)
	if n != 0 {
		t.Fatal("mint over rate.turnPerDayPerIp allowed")
	}
	expect(t, last, 429, "rate_limited")
	if n, last := mint(map[string]string{"CF-Connecting-IP": "198.51.100.8"}, 1); n != 1 {
		t.Fatalf("another address refused: %s", last.raw)
	}
	a.clock.Advance(24 * time.Hour)
	if n, last := mint(nil, 1); n != 1 {
		t.Fatalf("not reset the next UTC day: %s", last.raw)
	}
}

func mustID(t *testing.T, s string) slots.ID {
	t.Helper()
	b, ok := dec16(s)
	if !ok {
		t.Fatalf("slot id %q", s)
	}
	return slots.ID(b)
}
