package charity

import (
	"database/sql"
	"testing"
	"time"
)

// One retained aggregate can legitimately include more receipts than the
// file allows in a collection. No ledger rows or request logs are needed.
func seedConsumerReceipts(t *testing.T, db *sql.DB, uid, now int64, count int) {
	t.Helper()
	_, err := db.ExecContext(t.Context(), `WITH RECURSIVE series(n) AS (
 SELECT 1 UNION ALL SELECT n+1 FROM series WHERE n<?)
INSERT INTO logical_requests(id,user_id,route_kind,state,attempt_limit,caller_result_class,caller_status,
 accounting_state,settlement_destination,ledger_rows_remaining,created_at,terminal_at)
 SELECT printf('req_%021dA',n),?,'charity_chat_completions','terminal',1,'success',200,'committed','user',zeroblob(16),?,? FROM series`, count, uid, now, now)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.ExecContext(t.Context(), `INSERT INTO charity_reservations(
 logical_request_id,user_id,state,pricing_mode,discount_percent,
 request_user_price_milli,request_donor_reward_milli,
 uncached_user_price_milli,cache_write_user_price_milli,cache_read_user_price_milli,output_user_price_milli,
 uncached_donor_reward_milli,cache_write_donor_reward_milli,cache_read_donor_reward_milli,output_donor_reward_milli,
 token_reserve_milli,user_reserved_milli,original_charge_milli,user_charge_milli,donor_reward_total_mag,
 usage_uncached_input_tokens,usage_output_tokens,created_at,updated_at,finalized_at)
SELECT id,user_id,'committed','per_request',20,2500,1250,0,0,0,0,0,0,0,0,0,2500,2500,2000,?,
 1000000000000000,2,created_at,created_at,terminal_at FROM logical_requests WHERE user_id=? ORDER BY id`, u128Blob(t, 1250), uid)
	if err != nil {
		t.Fatal(err)
	}
}

func TestConsumerExportCountsReceiptsBeyondCollectionLimit(t *testing.T) {
	e := newCharityTestEnv(t)
	now := int64(charityTestNow)
	seedConsumerReceipts(t, e.store.DB(), e.callerID, now-31*86400, 10001)
	ctx := t.Context()
	if _, err := e.store.DB().ExecContext(ctx, `DELETE FROM logical_requests WHERE user_id=?`, e.callerID); err != nil {
		t.Fatal(err)
	}
	reader, err := e.store.ReadDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Rollback()
	start := time.Now()
	finish, err := e.service.PrepareConsumerTx(ctx, reader, e.callerID, now)
	if err != nil {
		t.Fatal(err)
	}
	if err := reader.Rollback(); err != nil {
		t.Fatal(err)
	}
	prepared := time.Since(start)
	tx := beginTestTx(t, e.store.DB())
	defer tx.Rollback()
	start = time.Now()
	got, err := finish(ctx, tx)
	t.Logf("10001 receipts: prepare %s, final transaction %s", prepared, time.Since(start))
	if err != nil {
		t.Fatal(err)
	}
	want := ConsumerExport{
		RequestCount: "10001", OriginalCharge: "25002.5", Charged: "20002", Saved: "5000.5", DonorReward: "12501.25",
		UncachedInput: "10001000000000000000", CacheWriteInput: "0", CacheReadInput: "0", Output: "20002", UsageUnknownCount: "0",
	}
	if got != want {
		t.Fatalf("consumer summary %+v, want %+v", got, want)
	}
}

func TestConsumerExportRechecksReceiptsUnderFinalAuthorization(t *testing.T) {
	e := newCharityTestEnv(t)
	now := int64(charityTestNow)
	ctx := t.Context()
	db := e.store.DB()
	seedConsumerReceipts(t, db, e.callerID, now-31*86400, 4)
	exec := func(tx *sql.Tx, q string, args ...any) {
		t.Helper()
		if _, err := tx.ExecContext(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	tx := beginTestTx(t, db)
	defer tx.Rollback()
	// Older than the window and retained, plus an unfinished request in
	// front of a newer settled one. Neither may be frozen in a wrong state.
	exec(tx, `UPDATE charity_reservations SET created_at=?,updated_at=?,finalized_at=? WHERE id=1`, now-terminalRetention, now-terminalRetention, now-terminalRetention)
	exec(tx, `UPDATE charity_reservations SET state='dispatched',dispatched_at=created_at,finalized_at=NULL WHERE id=3`)
	commitTestTx(t, tx)
	prepare := func() FinishConsumerExport {
		t.Helper()
		reader, err := e.store.ReadDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
		if err != nil {
			t.Fatal(err)
		}
		defer reader.Rollback()
		finish, err := e.service.PrepareConsumerTx(ctx, reader, e.callerID, now)
		if err != nil {
			t.Fatal(err)
		}
		return finish
	}
	finish := prepare()
	tx = beginTestTx(t, db)
	defer tx.Rollback()
	exec(tx, `UPDATE charity_reservations SET state='committed',finalized_at=?,user_charge_milli=1000,updated_at=? WHERE id=3`, now, now)
	// A new request at the same timestamp sorts behind the prefix.
	add := func(n int, state string, at int64, finalized any) {
		t.Helper()
		exec(tx, `INSERT INTO logical_requests(id,user_id,route_kind,state,attempt_limit,accounting_state,account_reserved_milli,settlement_destination,ledger_rows_remaining,created_at) VALUES(printf('req_%021dA',?),?,'charity_chat_completions','accepted',1,'reserved',0,'user',zeroblob(16),?)`, n, e.callerID, at)
		exec(tx, `INSERT INTO charity_reservations(logical_request_id,user_id,state,pricing_mode,discount_percent,
 request_user_price_milli,request_donor_reward_milli,uncached_user_price_milli,cache_write_user_price_milli,
 cache_read_user_price_milli,output_user_price_milli,uncached_donor_reward_milli,cache_write_donor_reward_milli,
 cache_read_donor_reward_milli,output_donor_reward_milli,token_reserve_milli,user_reserved_milli,original_charge_milli,
 user_charge_milli,donor_reward_total_mag,created_at,updated_at,finalized_at)
 SELECT printf('req_%021dA',?),user_id,?,pricing_mode,discount_percent,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
 zeroblob(16),?, ?,? FROM charity_reservations WHERE id=2`, n, state, at, now, finalized)
	}
	add(5, "released", now-31*86400, now)
	got, err := finish(ctx, tx)
	if err != nil || got.RequestCount != "4" || got.Charged != "5" || got.OriginalCharge != "7.5" {
		t.Fatalf("late changes: %+v %v", got, err)
	}
	commitTestTx(t, tx)
	finish = prepare()
	tx = beginTestTx(t, db)
	defer tx.Rollback()
	// Membership changed but the prefix row count did not. Backdated work
	// has a new ID and replaces a receipt removed by ordinary cleanup.
	exec(tx, `DELETE FROM charity_reservations WHERE id=1`)
	add(6, "reserved", now-31*86400-1, nil)
	got, err = finish(ctx, tx)
	if err != nil || got.RequestCount != "5" || got.Charged != "5" {
		t.Fatalf("replaced prefix: %+v %v", got, err)
	}
}
