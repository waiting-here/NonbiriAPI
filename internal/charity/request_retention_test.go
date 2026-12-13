package charity

import (
	"bytes"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/claim"
	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/economyaudit"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/logapi"
	"github.com/waiting-here/NonbiriAPI/internal/logapi/logtest"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

// One real request retries before succeeding. Its short-lived roots,
// accounting details and both kinds of receipt have different owners.
func TestRequestRetentionKeepsBothReceiptsAfterRetry(t *testing.T) {
	t.Run("donation hold", func(t *testing.T) { testRequestRetention(t, false) })
	t.Run("donor deleted", func(t *testing.T) { testRequestRetention(t, true) })
}

func testRequestRetention(t *testing.T, deleteDonor bool) {
	ctx := t.Context()
	e := newCharityTestEnv(t)
	rail := e.billingRail(t)
	write := e.store.DB()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := write.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	check := func(want int, q string, args ...any) {
		t.Helper()
		var n int
		if err := write.QueryRow(q, args...).Scan(&n); err != nil || n != want {
			t.Fatalf("%s = %d, want %d: %v", q, n, want, err)
		}
	}
	const day = 24 * 60 * 60
	const terminal = charityTestNow + 30
	const due = terminal + 30*day
	const expires = terminal + 400*day
	exec("INSERT INTO site_config(key,value,updated_at) VALUES('site_timezone_offset_minutes','480',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", charityTestNow)
	exec("UPDATE site_config SET value='1000' WHERE key='charity_token_reserve_milli'")
	request := e.billingRequest(t, rail, e.tokenModel, 1000, 2)
	if _, err := write.Exec("DELETE FROM logical_requests WHERE id=?", request.ID); err == nil {
		t.Fatal("deleted an active reservation")
	}
	first := e.billingDispatch(t, rail, request.ID, 1)
	if _, err := rail.CompleteAttempt(ctx, first, claim.AttemptOutcome{Kind: claim.ResultSynthetic, UpstreamStatus: 502}); err != nil {
		t.Fatal(err)
	}
	second := e.billingDispatch(t, rail, request.ID, 2)
	if err := rail.MarkResponseStarted(ctx, second); err != nil {
		t.Fatal(err)
	}
	if _, err := rail.CompleteAttempt(ctx, second, claim.AttemptOutcome{Kind: claim.ResultResponse, UpstreamStatus: 200, ProtocolSuccess: true, ResponseStarted: true, Usage: contract.Usage{Present: true, UncachedInputTokens: 1}}); err != nil {
		t.Fatal(err)
	}
	if _, err := rail.CompleteRequest(ctx, claim.CompleteRequestInput{RequestID: request.ID, Caller: claim.CallerResult{Class: claim.ResultSuccess, Status: 200}, Disposition: claim.AccountingCommit, ActualChargeMilli: 5}); err != nil {
		t.Fatal(err)
	}

	export := func(now int64) ConsumerExport {
		t.Helper()
		tx := beginTestTx(t, write)
		defer tx.Rollback()
		c, err := e.service.ExportConsumerTx(ctx, tx, e.callerID, now, 10)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	original := export(terminal)
	if original.RequestCount != "1" || original.Charged != "0.004" || original.DonorReward != "0.002" {
		t.Fatal(original)
	}
	if deleteDonor {
		tx := beginTestTx(t, write)
		if err := rail.PrepareAccountDeletion(ctx, tx, e.donorID, terminal); err != nil {
			t.Fatal(err)
		}
		if err := e.donation.PrepareAccountDeletion(ctx, tx, e.donorID, terminal); err != nil {
			t.Fatal(err)
		}
		deleteBillingIdentity(t, tx, e.donorID)
		commitTestTx(t, tx)
	}
	var retention claim.TerminalRetention
	scan := func(now int64, want int) {
		t.Helper()
		page, err := retention.Retain(ctx, write, now, 5)
		if err != nil || page.Deleted != want {
			t.Fatalf("retire at %d: %+v %v", now, page, err)
		}
	}

	vault, err := secret.New(bytes.Repeat([]byte{charityTestMasterKeyByte}, secret.MasterKeyBytes))
	if err != nil {
		t.Fatal(err)
	}
	defer vault.Close()
	admin := logtest.Admin(t, write)
	logs, err := logapi.NewRepositoryWithReader(write, e.store.ReadDB(), vault, admin)
	if err != nil {
		t.Fatal(err)
	}
	clearLog := func(now int64, want int) {
		t.Helper()
		res, err := logs.RetainLifecycleRequestLogs(ctx, now, 10, time.Now().Add(30*time.Second))
		if err != nil || res.RequestLogsDeleted != want {
			t.Fatalf("logs: %+v %v", res, err)
		}
	}
	check(2, "SELECT count(*) FROM request_attempts")
	clearLog(due-1, 0)
	scan(due-1, 0)
	clearLog(due, 1)
	check(0, "SELECT count(*) FROM request_attempts")
	scan(due, 0) // A log expiring cannot outrun the ledger projection.

	tx := beginTestTx(t, write)
	if _, err := economyaudit.AdvanceTx(ctx, tx, due); err != nil {
		t.Fatal(err)
	}
	commitTestTx(t, tx)
	drain := func(now int64) {
		t.Helper()
		for range 30 {
			r, err := ledger.RetainDetails(ctx, e.store, now, 2)
			if err != nil {
				t.Fatal(err)
			}
			if !r.More {
				return
			}
		}
		t.Fatal("ledger rechecks did not finish")
	}
	drain(due)
	check(0, "SELECT count(*) FROM credit_entries")
	check(1, "SELECT count(*) FROM logical_requests")
	check(2, "SELECT count(*) FROM dispatch_claims")
	scan(due-1, 0)
	if !deleteDonor {
		exec(`INSERT INTO legal_holds(id,object_kind,object_ref,state,revision,basis,created_by_user_id,created_at,expires_at)
      VALUES(?,'donation',CAST(? AS TEXT),'active',1,'retain donation',?,?,?)`, mustOpaqueID(t, "lgh_"), e.donationID, admin.AdminID, terminal, due+1)
		scan(due, 0)
		exec(`UPDATE legal_holds SET state='expired',revision=revision+1,ended_at=expires_at,end_reason='expired',retain_until=expires_at+34560000 WHERE object_kind='donation'`)
	}
	scan(due+1, 1)
	drain(due + 1)
	scan(due+1, 0)
	for _, table := range []string{"logical_requests", "dispatch_claims", "dispatch_service_health", "dispatch_response_starts", "credit_operations", "credit_retention_work"} {
		check(0, "SELECT count(*) FROM "+table)
	}
	e.billingBalance(t, e.callerID, 9996)
	if !deleteDonor {
		e.billingBalance(t, e.donorID, 10002)
	}
	e.requirePending(t, 4, 0, 1)

	cleanup := func(now int64) {
		t.Helper()
		tx := beginTestTx(t, write)
		if _, err := e.service.CleanupTx(ctx, tx, now, 100); err != nil {
			t.Fatal(err)
		}
		commitTestTx(t, tx)
	}
	cleanup(expires - 1)
	check(1, "SELECT count(*) FROM charity_reservations WHERE logical_request_id=?", request.ID)
	check(2, "SELECT count(*) FROM donation_usage_reservations WHERE claim_id IN (?,?)", first.ClaimID(), second.ClaimID())
	if after := export(expires - 1); after != original {
		t.Fatalf("export changed: %+v -> %+v", original, after)
	}
	// Even without its request root, a consumer deletion detaches the receipt.
	tx = beginTestTx(t, write)
	if err := rail.PrepareAccountDeletion(ctx, tx, e.callerID, expires-1); err != nil {
		t.Fatal(err)
	}
	var attached int
	if err := tx.QueryRow("SELECT count(*) FROM charity_reservations WHERE user_id IS NOT NULL").Scan(&attached); err != nil || attached != 0 {
		t.Fatal(attached, err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	if after := export(expires); after.RequestCount != "0" {
		t.Fatalf("expired export: %+v", after)
	}
	cleanup(expires)
	check(0, "SELECT count(*) FROM charity_reservations")
	check(0, "SELECT count(*) FROM donation_usage_reservations")
	check(0, "SELECT count(*) FROM pragma_foreign_key_check")
}
