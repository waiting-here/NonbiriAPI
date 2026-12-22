package lakenotes

import (
	"bytes"
	"reflect"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/lakenotes/receipt"
)

func TestCheckpointRetryReadsFrozenReceipt(t *testing.T) {
	f := newFixture(t)
	f.enable(t)
	ctx := f.ctx(f.user)
	p := f.profile(t)
	start, err := f.service.Start(ctx, f.user, testKey(5090), StartInput{p.Revision})
	if err != nil {
		t.Fatal(err)
	}
	f.now.Add(2 * int64(time.Second))
	in := checkpoint(start.Value.Cast, 120)
	id := start.Value.Cast.ID
	first, err := f.service.Checkpoint(ctx, f.user, id, testKey(5091), in)
	if err != nil {
		t.Fatal(err)
	}
	hash, err := idempotency.KeyHash(testKey(5091))
	if err != nil {
		t.Fatal(err)
	}
	var raw []byte
	var created, expires int64
	if err = f.database.QueryRow("SELECT response_body,created_at,expires_at FROM idempotency_records WHERE scope='lake_notes' AND key_hash=?", hash[:]).Scan(&raw, &created, &expires); err != nil {
		t.Fatal(err)
	}
	saved, err := receipt.Unpack(raw)
	if err != nil || !bytes.Equal(saved, first.freshJSON) || len(raw) >= len(saved) || expires-created != idempotency.ReplayWindowSeconds {
		t.Fatal("checkpoint storage", err, len(raw), len(saved))
	}
	t.Logf("checkpoint receipt %d -> %d bytes", len(saved), len(raw))
	// Keep the original revision and progress, while projecting the new read-only controller.
	changed, err := f.service.Pause(ctx, f.user, id, testKey(5092), control(first.Value.Cast))
	if err != nil || changed.Value.Cast.Revision == first.Value.Cast.Revision {
		t.Fatal("fixture did not change", err)
	}
	again, err := f.service.Checkpoint(ctx, f.user, id, testKey(5091), in)
	if err != nil || !again.Replayed || again.Value.Cast.Revision != first.Value.Cast.Revision || !again.Value.Cast.Paused || !again.Value.Cast.Readonly || again.Value.Cast.AckTick != first.Value.Cast.AckTick || again.Value.Profile.Revision != first.Value.Profile.Revision {
		t.Fatal("replay used current state", err)
	}
	if !reflect.DeepEqual(again.Value.Profile.Cast, &again.Value.Cast) {
		t.Fatal("profile refresh would undo the read-only pause in a recovered checkpoint")
	}
}
