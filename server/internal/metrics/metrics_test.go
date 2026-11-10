package metrics

import (
	"encoding/json"
	"net/http/httptest"
	"testing"
)

func TestCountersAndHandler(t *testing.T) {
	m := New()
	m.Inc(SlotCreated)
	m.Inc(SlotCreated)
	m.Inc("slot.close.ttl")
	if got := m.Get(SlotCreated); got != 2 {
		t.Fatalf("SlotCreated = %d", got)
	}
	if got := m.Get("missing"); got != 0 {
		t.Fatalf("missing = %d", got)
	}
	rec := httptest.NewRecorder()
	m.Handler().ServeHTTP(rec, httptest.NewRequest("GET", "/debug/vars", nil))
	var out map[string]int64
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("handler JSON: %v (%s)", err, rec.Body.String())
	}
	if out["slot.close.ttl"] != 1 {
		t.Fatalf("got %v", out)
	}
	if New().Get(SlotCreated) != 0 {
		t.Fatal("instances must be independent")
	}
}
