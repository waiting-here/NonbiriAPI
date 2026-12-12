package lakenotes

import (
	"bytes"
	"errors"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

func TestLakeReceiptBytesAndLimits(t *testing.T) {
	small := []byte(`{"cast":{"id":"lnc_example"}}`)
	if got := packReceipt(small); !bytes.Equal(small, got) {
		t.Fatal("small identity changed")
	}
	long := []byte(`{"lines":"`)
	long = append(long, bytes.Repeat([]byte("v"), idempotency.MaxResponseBytes-len(long)-2)...)
	long = append(long, '"', '}')
	packed := packReceipt(long)
	if len(packed) >= len(long) || packed[0] != compressedReceipt {
		t.Fatal("large repeated body not compressed")
	}
	for _, input := range [][]byte{long, packed} {
		got, err := unpackReceipt(input)
		if err != nil || !bytes.Equal(got, long) {
			t.Fatal("lost exact JSON bytes", err)
		}
	}
	corrupt := bytes.Clone(packed)
	corrupt[len(corrupt)-1] ^= 1
	for _, input := range [][]byte{nil, packed[:1], packed[:len(packed)-1], corrupt, append(bytes.Clone(packed), 1), packReceipt(append(long, ' '))} {
		if _, err := unpackReceipt(input); !errors.Is(err, ErrInvariant) {
			t.Fatal("invalid receipt accepted", len(input), err)
		}
	}
}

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
	saved, err := unpackReceipt(raw)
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
}
