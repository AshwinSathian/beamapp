package signal

import (
	"errors"
	"testing"
	"time"

	"beamapp/server/internal/slots"
	"beamapp/server/internal/testutil"
)

// ADR-0013: a sender that leaves before anyone claimed the link frees the slot at once; nobody else could use
// it. Once claimed, one bye still waits for the other side (TestByeFromBothClosesSlot).
func TestSenderByeClosesUnclaimedSlot(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	sl, stok, err := e.store.Create("203.0.113.1")
	if err != nil {
		t.Fatal(err)
	}
	s := e.dial()
	send(t, s, join(sl.ID, slots.Sender, stok))
	if m := recv(t, s); m["t"] != "joined" {
		t.Fatalf("sender joined = %v", m)
	}
	send(t, s, msg{"t": "bye", "reason": "cancel"})
	testutil.Eventually(t, 2*time.Second, "unclaimed slot closed after sender bye", func() bool {
		_, err := e.store.Get(sl.ID)
		return errors.Is(err, slots.ErrExpired)
	})
}

func TestOneByeKeepsClaimedSlot(t *testing.T) {
	defer testutil.Recover(t)
	e := newEnv(t)
	s, _, id := e.pair()
	send(t, s, msg{"t": "bye", "reason": "cancel"})
	time.Sleep(200 * time.Millisecond)
	if _, err := e.store.Get(id); err != nil {
		t.Fatalf("claimed slot closed after one bye: %v", err)
	}
}
