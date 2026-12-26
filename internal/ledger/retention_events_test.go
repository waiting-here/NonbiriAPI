package ledger

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db/creditretention"
)

func TestRetentionStopsAtFirstUnexpiredOperation(t *testing.T) {
	store := openLedgerTestStore(t)
	ctx := t.Context()
	tx := beginLedgerTestTx(t, store.DB())
	user, wallet := seedLedgerUser(t, tx, "retention-order")
	external, err := CodedAccount(ctx, tx, "external")
	if err != nil {
		t.Fatal(err)
	}
	// IDs run in reverse, and the last timestamp is earlier than the second.
	// The external account snapshots require replay in ledger sequence.
	for i, at := range []int64{ledgerTestNow, ledgerTestNow + 1, ledgerTestNow} {
		meta := Meta{OperationID: fmt.Sprintf("op_%021dA", 3-i), ActorUserID: user, CreatedAt: at}
		p, err := NewAdminUserAdjustment(meta, wallet.ID, external.ID, AmountFromMilli(1), 0, Amount{}, "retention")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = Apply(ctx, tx, p); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = tx.Exec(`UPDATE economy_audit_checkpoint SET last_ledger_seq=3,
 first_ledger_seq=1,first_occurred_at=?,offset_minutes=0 WHERE id=1`, ledgerTestNow); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	check := func(age int64, want int, through int64) {
		t.Helper()
		got, err := RetainDetails(ctx, store, ledgerTestNow+DetailRetentionSeconds+age, 100)
		if err != nil || got.Processed != want || got.More != (want > 0) || got.Rechecked {
			t.Fatal(got, err)
		}
		verify := beginLedgerTestTx(t, store.DB())
		defer verify.Rollback()
		var seq, remaining int64
		if err = verify.QueryRow(`SELECT through_seq,(SELECT count(*) FROM credit_entries) FROM credit_compaction WHERE id=1`).Scan(&seq, &remaining); err != nil || seq != through || remaining != 2*(3-through) {
			t.Fatal(seq, remaining, err)
		}
		if err := ValidateRecovery(ctx, verify); err != nil {
			t.Fatal(err)
		}
		// Force the per-account SQL walk on the same posting order and cutoff.
		if err := validateRetainedLedger(ctx, verify, through, 3, 1); err != nil {
			t.Fatal(err)
		}
		if remaining == 0 {
			// Even accounts without any remaining lines must match the opening.
			if _, err := verify.Exec("UPDATE credit_accounts SET balance_sign=0,balance_mag=zeroblob(16) WHERE id=?", wallet.ID); err != nil {
				t.Fatal(err)
			}
			for _, limit := range []int{1, maxReplayAccounts} {
				if err := validateRetainedLedger(ctx, verify, through, 3, limit); err != ErrInvariant {
					t.Fatalf("account limit %d accepted a broken opening balance: %v", limit, err)
				}
			}
		}
	}
	check(0, 1, 1)
	check(0, 0, 1)
	check(1, 2, 3)
}

// Exercise the same released SQLite receipt constraints and triggers as a
// deployed instance, including recovery after closing the last connection.
func TestRetentionRevisitsOnlyChangedReceipts(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "ledger.db")
	open := func() *sql.DB {
		d, err := sql.Open("sqlite", path+"?_pragma=foreign_keys(1)&_pragma=busy_timeout(2000)")
		if err != nil {
			t.Fatal(err)
		}
		d.SetMaxOpenConns(1)
		return d
	}
	db := open()
	defer func() { db.Close() }()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.ExecContext(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	schema, err := os.ReadFile("../db/generation_two.sql")
	if err != nil {
		t.Fatal(err)
	}
	exec("PRAGMA journal_mode=WAL")
	exec(string(schema))
	exec(creditretention.Schema())
	exec(`INSERT INTO users(id,username,is_admin,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
 VALUES(1,'retention test',1,zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),100,100)`)
	const size = 1600
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for i := 1; i <= size; i++ {
		id := fmt.Sprintf("op_%021dA", i)
		if _, err := tx.ExecContext(ctx, `INSERT INTO credit_operations(id,ledger_seq,kind,source_type,source_id,source_seq,donation_credit_delta_sign,donation_credit_delta_mag,created_at,compacted)
  VALUES(?,?,'checkin_award','operation',?,zeroblob(16),0,zeroblob(16),100,1)`, id, i, id); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO checkins(user_id,site_day,award_milli,operation_id,created_at) VALUES(1,date('2010-01-01',?||' days'),1000,?,100)`, i, id); err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	exec("UPDATE credit_compaction SET through_seq=?,details_before=101 WHERE id=1", size)
	exec("INSERT INTO economy_audit_checkpoint(id,last_ledger_seq,first_ledger_seq,first_occurred_at,offset_minutes,opening_known,updated_at) VALUES(1,?,1,100,0,1,100)", size)
	count := func(q string) int {
		t.Helper()
		var n int
		if err := db.QueryRowContext(ctx, q).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	read := open()
	defer read.Close()
	run := func(now int64, want int) {
		t.Helper()
		var n int
		for {
			r, err := retainDetails(ctx, db, read, now, 100)
			if err != nil {
				t.Fatal(err)
			}
			if r.Rechecked != (r.Processed > 0) {
				t.Fatalf("recheck classification: %+v", r)
			}
			n += r.Processed
			if !r.More {
				break
			}
		}
		if n != want {
			t.Fatalf("processed %d, want %d", n, want)
		}
	}
	for i := range 3 {
		run(DetailRetentionSeconds+900+int64(i), 0)
	}
	started, stop, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	var probes int
	var wait time.Duration
	go func() {
		defer close(done)
		close(started)
		for {
			select {
			case <-stop:
				return
			default:
			}
			at := time.Now()
			var one int
			if err := db.QueryRow("SELECT 1").Scan(&one); err != nil {
				return
			}
			wait += time.Since(at)
			probes++
			time.Sleep(100 * time.Microsecond)
		}
	}()
	<-started
	var elapsed time.Duration
	func() {
		defer func() { close(stop); <-done }()
		start := time.Now()
		for i := range 12 {
			run(DetailRetentionSeconds+1000+int64(i), 0)
		}
		elapsed = time.Since(start)
	}()

	t.Logf("compacted receipts=%d idle passes=12 visited=0 elapsed=%s writer_probes=%d writer_wait_total=%s", size, elapsed, probes, wait)
	if count("SELECT count(*) FROM credit_operations") != size {
		t.Fatal("lost referenced headers")
	}
	tx, err = db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec("DELETE FROM checkins WHERE id=2"); err != nil {
		t.Fatal(err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	if count("SELECT count(*) FROM credit_retention_work") != 0 {
		t.Fatal("rolled back deletion enqueued work")
	}
	exec("DELETE FROM checkins WHERE id IN (1,3)")
	if count("SELECT count(*) FROM credit_retention_work WHERE hold_id IS NULL") != 2 {
		t.Fatal("wrong released headers")
	}
	// A replacement receipt acquired the first operation before background processing.
	exec(`INSERT INTO checkins(user_id,site_day,award_milli,operation_id,created_at) VALUES(1,'2025-01-01',1000,?,100)`, fmt.Sprintf("op_%021dA", 1))
	read.Close()
	db.Close()
	db = open()
	read = open()
	defer read.Close()
	run(DetailRetentionSeconds+1100, 2)
	if count("SELECT count(*) FROM credit_operations WHERE ledger_seq=1") != 1 || count("SELECT count(*) FROM credit_operations WHERE ledger_seq=3") != 0 {
		t.Fatal("failed to recheck current references")
	}
	exec("DELETE FROM checkins WHERE site_day='2025-01-01'")
	run(DetailRetentionSeconds+1101, 1)
	if count("SELECT count(*) FROM credit_operations") != size-2 {
		t.Fatal("remaining ledger headers")
	}
	// One operation has both a receipt and a legal hold on its paired request.
	// The write-side check selects the remaining protector after either change.
	op := fmt.Sprintf("op_%021dA", 4)
	req := "req_" + op[3:]
	hold := fmt.Sprintf("lgh_%021dA", 4)
	exec(`INSERT INTO logical_requests(id,user_id,route_kind,model_snapshot,state,attempt_limit,accounting_state,settlement_destination,ledger_rows_remaining,created_at,terminal_at,caller_result_class,caller_status)
 VALUES(?,1,'openai_chat_completions','test','terminal',1,'none','user',zeroblob(16),100,101,'success',200)`, req)
	exec(`INSERT INTO request_logs(logical_request_id,user_id,model,route_kind,started_at,completed_at,caller_result_class,caller_status,status_code)
 VALUES(?,1,'test','openai_chat_completions',100,101,'success',200,200)`, req)
	exec(`INSERT INTO legal_holds(id,object_kind,object_ref,state,revision,basis,created_by_user_id,created_at,expires_at)
 SELECT ?,'request_log',CAST(id AS TEXT),'active',1,'held evidence',1,102,200 FROM request_logs WHERE logical_request_id=?`, hold, req)
	// The same full page also contains a replacement receipt and unprotected
	// headers. A failed delete must put every work item back for the retry.
	exec("DELETE FROM checkins WHERE operation_id=? OR id BETWEEN 8 AND 106", op)
	exec(`INSERT INTO checkins(user_id,site_day,award_milli,operation_id,created_at) VALUES(1,'2025-01-03',1000,?,100)`, fmt.Sprintf("op_%021dA", 8))
	exec(`CREATE TRIGGER stop_header BEFORE DELETE ON credit_operations WHEN OLD.ledger_seq=50
 BEGIN SELECT RAISE(ABORT,'cannot remove header'); END`)
	if _, err := retainDetails(ctx, db, read, DetailRetentionSeconds+1200, 100); err == nil || !strings.Contains(err.Error(), "cannot remove header") {
		t.Fatal("expected injected header failure", err)
	}
	if count("SELECT count(*) FROM credit_retention_work WHERE hold_id IS NULL") != 100 ||
		count("SELECT count(*) FROM credit_operations WHERE ledger_seq=4 OR ledger_seq BETWEEN 8 AND 106") != 100 {
		t.Fatal("partial recheck after header failure")
	}
	exec("DROP TRIGGER stop_header")
	run(DetailRetentionSeconds+1200, 100)
	if count("SELECT count(*) FROM credit_operations WHERE ledger_seq BETWEEN 8 AND 106") != 1 ||
		count("SELECT count(*) FROM credit_operations WHERE ledger_seq=8") != 1 {
		t.Fatal("failed to keep exactly the new receipt")
	}
	if count("SELECT count(*) FROM credit_retention_work WHERE hold_id IS NOT NULL") != 1 {
		t.Fatal("unobserved legal protection")
	}
	run(DetailRetentionSeconds+1201, 0)
	exec(`INSERT INTO checkins(user_id,site_day,award_milli,operation_id,created_at) VALUES(1,'2025-01-02',1000,?,100)`, op)
	exec(`UPDATE legal_holds SET state='expired',revision=2,ended_at=expires_at,end_reason='expired',retain_until=expires_at+34560000 WHERE id=?`, hold)
	read.Close()
	db.Close()
	db = open()
	read = open()
	defer read.Close()
	run(DetailRetentionSeconds+1202, 1)
	if count("SELECT count(*) FROM credit_operations WHERE ledger_seq=4") != 1 {
		t.Fatal("lost second receipt after hold expiry")
	}
	exec("DELETE FROM checkins WHERE operation_id=?", op)
	run(DetailRetentionSeconds+1203, 1)
	if count("SELECT count(*) FROM credit_operations WHERE ledger_seq=4") != 0 {
		t.Fatal("operation outlived its last protection")
	}

}

func TestRecoveryReplaysOnlyLinesAfterTheOpening(t *testing.T) {
	one := AmountFromMilli(1)
	debt := AmountFromMilli(-1)
	balances := replayBalances{
		1: {asset: General, running: one, restricted: true},
		2: {asset: Game},
	}
	ops := []Result{
		{LedgerSeq: 8, Entries: []Entry{{AccountID: 1, Asset: General, Delta: one}}},
		{LedgerSeq: 9, Entries: []Entry{{AccountID: 0, Asset: Game, Delta: one}, {AccountID: 2, Asset: Game, Delta: debt, BalanceAfter: &debt}}},
	}
	if err := balances.advance(ops, 8); err != nil || balances[1].running != one || balances[2].running != debt {
		t.Fatalf("protected, deleted and signed balances: %v", err)
	}
	for _, line := range []Entry{
		{AccountID: 1, Asset: General, Delta: AmountFromMilli(-2)},
		{AccountID: 2, Asset: Game, Delta: one, BalanceAfter: &debt},
		{AccountID: 1, Asset: Game, Delta: one},
	} {
		if err := balances.advance([]Result{{LedgerSeq: 10, Entries: []Entry{line}}}, 8); err != ErrInvariant {
			t.Fatalf("accepted invalid posting %+v: %v", line, err)
		}
	}
}
