package adapters

import (
	"errors"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/lifecycle"
)

func TestLedgerRetentionReportsMissingProjectedOperation(t *testing.T) {
	f := openAdapterFixture(t)
	a := NewLedgerRetention(f.store)
	// The audit checkpoint says the first operation exists, but its
	// unprocessed header is gone. An idle success would hide this gap.
	if _, err := f.store.DB().Exec(`UPDATE economy_audit_checkpoint
 SET last_ledger_seq=1, first_ledger_seq=1, first_occurred_at=0, offset_minutes=0 WHERE id=1`); err != nil {
		t.Fatal(err)
	}
	got, err := a.Retain(t.Context(), adapterTestNow, 1, time.Now().Add(lifecycle.WorkerBudget))
	if got != (lifecycle.WorkResult{}) || !errors.Is(err, lifecycle.ErrInvariant) || !errors.Is(err, ledger.ErrInvariant) {
		t.Fatal(got, err)
	}
}
