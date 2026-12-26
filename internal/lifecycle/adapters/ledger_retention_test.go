package adapters

import (
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/lifecycle"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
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

func TestLedgerRetentionPagesPastUnsettledRequestsAndRetriesTheSameBatch(t *testing.T) {
	f := openAdapterFixture(t)
	a := NewLedgerRetention(f.store)
	db := f.store.DB()
	const terminal = adapterTestNow - ledger.DetailRetentionSeconds
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	id := func(n int) string { return fmt.Sprintf("req_%021dA", n) }
	for i := 1; i <= 6; i++ {
		exec(`INSERT INTO logical_requests(id,route_kind,state,attempt_limit,caller_result_class,
 accounting_state,settlement_destination,ledger_rows_remaining,created_at,terminal_at)
 VALUES(?,'openai_chat_completions','terminal',1,'cancelled','none','user',zeroblob(16),?,?)`, id(i), terminal, terminal)
	}
	exec("UPDATE logical_requests SET accounting_state='reserved' WHERE id=?", id(1))
	exec("UPDATE logical_requests SET ledger_rows_remaining=randomblob(16) WHERE id=?", id(2))
	exec("UPDATE logical_requests SET terminal_at=? WHERE id=?", terminal+1, id(6))
	exec(`INSERT INTO logical_requests(id,route_kind,state,attempt_limit,accounting_state,
 settlement_destination,ledger_rows_remaining,created_at) VALUES(?,'openai_chat_completions',
 'running',1,'none','user',zeroblob(16),?)`, id(7), terminal)
	check := func(ids ...int) {
		t.Helper()
		var n int
		if err := db.QueryRow("SELECT count(*) FROM logical_requests").Scan(&n); err != nil || n != len(ids) {
			t.Fatal(n, ids, err)
		}
		for _, i := range ids {
			if err := db.QueryRow("SELECT count(*) FROM logical_requests WHERE id=?", id(i)).Scan(&n); err != nil || n != 1 {
				t.Fatal(i, n, err)
			}
		}
	}
	step := func(now int64) (lifecycle.WorkResult, error) {
		return a.Retain(t.Context(), now, 2, time.Now().Add(30*time.Second))
	}
	metrics := observability.NewPerformance()
	f.store.SetConnectionObserver(metrics)
	r, err := step(adapterTestNow)
	f.store.SetConnectionObserver(nil)
	if err != nil || r.Processed != 2 || !r.More || r.LedgerWork != observability.TerminalRequestScan {
		t.Fatal(r, err)
	}
	var observedSweep bool
	for _, row := range metrics.Drain() {
		if row.Route == "occupancy.transaction.retention.terminal_requests" && row.Completed == 1 {
			observedSweep = true
		}
	}
	if !observedSweep {
		t.Fatal("terminal request sweep did not record its transaction")
	}
	check(1, 2, 3, 4, 5, 6, 7)
	exec(`CREATE TRIGGER interrupt_request_retention BEFORE DELETE ON logical_requests
 WHEN OLD.id=printf('req_%021dA',4) BEGIN SELECT RAISE(ABORT,'test interrupted batch'); END`)
	if _, err := step(adapterTestNow); err == nil {
		t.Fatal("failed retention reported success")
	}
	check(1, 2, 3, 4, 5, 6, 7)
	exec("DROP TRIGGER interrupt_request_retention")
	if _, err := step(adapterTestNow); err != nil {
		t.Fatal(err)
	}
	check(1, 2, 5, 6, 7)
	a = NewLedgerRetention(f.store)
	finish := func(now int64) {
		t.Helper()
		for range 8 {
			r, err := step(now)
			if err != nil {
				t.Fatal(err)
			}
			if !r.More {
				return
			}
		}
		t.Fatal("protected requests stranded the scan")
	}
	finish(adapterTestNow)
	check(1, 2, 6, 7)
	exec("UPDATE logical_requests SET accounting_state='released',ledger_rows_remaining=zeroblob(16) WHERE id IN (?,?)", id(1), id(2))
	finish(adapterTestNow + 1)
	check(7)
}
