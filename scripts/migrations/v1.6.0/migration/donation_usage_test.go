package migration

import (
	"bytes"
	"fmt"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/db/donorreceipt"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
)

// Test against the fixed-width layout used by the last release, including
// detached receipts and rowid gaps left by deletion. Cross every byte
// boundary in both directions without converting the counters to int64.
func TestDonationUsageUpgradePreservesUnsignedOrderAndExpiry(t *testing.T) {
	store, err := db.Open(bootstrapTestPath(t, "detached.sqlite"), bootstrapTestVault(t))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	source := store.DB()
	dbtest.RestoreSchema63Fixture(t, source)

	bounds := []db.U128{{}}
	var max db.U128
	for i := len(max) - 1; i >= 0; i-- {
		var low db.U128
		low[i] = 1
		max[i] = 255
		bounds = append(bounds, low, max)
	}
	for i, g := range bounds {
		s := bounds[len(bounds)-1-i]
		mustExec(t, source, `INSERT INTO donation_usage_reservations(
            rowid,claim_id,donation_key_id,streak_generation,claim_seq,
            price_reserved_milli,calls_reserved,tokens_reserved,state,
            created_at,finalized_at,streak_disposition,failure_origin)
            VALUES(?,?,NULL,?,?,111,1,77,'released',41,?,'neutral','platform')`,
			999-3*i, fmt.Sprintf("clm_%021dA", i), g[:], s[:], 100+i)
	}
	mustExec(t, source, copyDonationUsage)
	rows, err := source.Query(`SELECT rowid,finalized_at,streak_generation,claim_seq,generation_key,sequence_key
        FROM donation_usage_reservations WHERE donation_key_id IS NULL AND state='released'
        ORDER BY generation_key`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	count := 0
	for rows.Next() {
		var row, at int
		var g, s, gk, sk []byte
		if err := rows.Scan(&row, &at, &g, &s, &gk, &sk); err != nil {
			t.Fatal(err)
		}
		if count >= len(bounds) || row != 999-3*count || at != 100+count {
			t.Fatalf("receipt %d: row %d finalized at %d", count, row, at)
		}
		gen, seq := bounds[count], bounds[len(bounds)-1-count]
		if !bytes.Equal(g, gen[:]) || !bytes.Equal(s, seq[:]) ||
			!bytes.Equal(gk, donorreceipt.OrderKey(gen)) || !bytes.Equal(sk, donorreceipt.OrderKey(seq)) {
			t.Fatalf("receipt %d: generation %x (%x), sequence %x (%x)", count, g, gk, s, sk)
		}
		count++
	}
	if err := rows.Err(); err != nil || count != len(bounds) {
		t.Fatalf("got %d of %d detached receipts: %v", count, len(bounds), err)
	}
}
