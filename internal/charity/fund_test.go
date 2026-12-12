package charity

import (
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/claim"
	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/credits"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

func (e *charityTestEnv) requirePending(t *testing.T, ordinary, penalty, count int64) {
	t.Helper()
	var pending, fines []byte
	var calls int64
	if err := e.store.DB().QueryRow("SELECT pending_milli,pending_penalty_milli,pending_count FROM credit_fund WHERE id=1").Scan(&pending, &fines, &calls); err != nil {
		t.Fatal(err)
	}
	assertU128(t, pending, ordinary, "ordinary charity receipts")
	assertU128(t, fines, penalty, "collected context penalties")
	if calls != count {
		t.Fatalf("pending receipts = %d, want %d", calls, count)
	}
}

func (e *charityTestEnv) pricedCall(t *testing.T, rail *claim.Service, tokens int64) claim.CompleteRequestInput {
	t.Helper()
	request := e.billingRequest(t, rail, e.tokenModel, 5, 1)
	h := e.billingDispatch(t, rail, request.ID, 1)
	if _, err := rail.CompleteAttempt(t.Context(), h, claim.AttemptOutcome{
		Kind: claim.ResultResponse, UpstreamStatus: 200, ProtocolSuccess: true, ResponseStarted: true,
		Usage: contract.Usage{Present: true, UncachedInputTokens: tokens},
	}); err != nil {
		t.Fatal(err)
	}
	return claim.CompleteRequestInput{RequestID: request.ID, Caller: claim.CallerResult{Class: claim.ResultSuccess, Status: 200}, Disposition: claim.AccountingCommit}
}

func (e *charityTestEnv) setBillingBalance(t *testing.T, amount int64) {
	t.Helper()
	ctx := t.Context()
	tx := beginTestTx(t, e.store.DB())
	defer tx.Rollback()
	caller, err := ledger.UserAccount(ctx, tx, e.callerID)
	if err != nil {
		t.Fatal(err)
	}
	external, err := ledger.CodedAccount(ctx, tx, "external")
	if err != nil {
		t.Fatal(err)
	}
	adjust, err := ledger.NewAdminUserAdjustment(ledger.Meta{OperationID: mustOpaqueID(t, "op_"), ActorUserID: e.callerID, CreatedAt: charityTestNow},
		caller.ID, external.ID, ledger.AmountFromMilli(amount-caller.Balance.Big().Int64()), 0, ledger.Amount{}, "set available test balance")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ledger.Apply(ctx, tx, adjust); err != nil {
		t.Fatal(err)
	}
	commitTestTx(t, tx)
}

func TestFundAccrualConcurrentOveragesAndReplay(t *testing.T) {
	e := newCharityTestEnv(t)
	rail := e.billingRail(t)
	ctx := t.Context()
	// Both requests reserve 5 and cost 7. Only one extra milli-credit
	// remains to cover both overages, whichever completion runs first.
	e.setBillingBalance(t, 11)
	a, b := e.pricedCall(t, rail, 2), e.pricedCall(t, rail, 2)
	e.requirePending(t, 0, 0, 0)
	start, done := make(chan struct{}), make(chan error, 4)
	for _, input := range []claim.CompleteRequestInput{a, b, a, b} {
		go func() {
			<-start
			_, err := rail.CompleteRequest(ctx, input)
			done <- err
		}()
	}
	close(start)
	for range 4 {
		if err := <-done; err != nil {
			t.Error(err)
		}
	}
	e.requirePending(t, 11, 0, 2)
	e.billingBalance(t, e.callerID, -3)
	e.billingBalance(t, e.donorID, 10008)
}

func TestFundAccrualPaysOrdinaryChargeFirst(t *testing.T) {
	e := newCharityTestEnv(t)
	rail := e.billingRail(t)
	e.setBillingBalance(t, 9)
	policy := credits.ContextPricing{Penalty: &credits.ContextPenalty{InputThreshold: 2, Fine: 700}}
	if _, err := e.store.DB().Exec("UPDATE charity_models SET context_pricing=? WHERE id=?", policy.Encode(), e.tokenModel); err != nil {
		t.Fatal(err)
	}
	input := e.pricedCall(t, rail, 2)
	if _, err := rail.CompleteRequest(t.Context(), input); err != nil {
		t.Fatal(err)
	}
	e.requirePending(t, 7, 2, 1)
	e.billingBalance(t, e.callerID, -698)
	e.billingBalance(t, e.donorID, 10004)
}

func TestFundAccrualDetachedCaller(t *testing.T) {
	for _, tc := range []struct {
		name              string
		tokens, collected int64
	}{
		{"unused reservation", 1, 4},
		{"uncollectible overage", 2, 5},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newCharityTestEnv(t)
			rail := e.billingRail(t)
			input := e.pricedCall(t, rail, tc.tokens)
			tx := beginTestTx(t, e.store.DB())
			if err := rail.PrepareAccountDeletion(t.Context(), tx, e.callerID, charityTestNow+30); err != nil {
				t.Fatal(err)
			}
			deleteBillingIdentity(t, tx, e.callerID)
			commitTestTx(t, tx)
			if _, err := rail.CompleteRequest(t.Context(), input); err != nil {
				t.Fatal(err)
			}
			e.requirePending(t, tc.collected, 0, 1)
		})
	}
}

func TestFundAccrualRollsBackWithSettlement(t *testing.T) {
	e := newCharityTestEnv(t)
	rail := e.billingRail(t)
	input := e.pricedCall(t, rail, 1)
	for _, point := range []string{"UPDATE OF pending_milli ON credit_fund", "INSERT ON credit_operations WHEN NEW.kind='charity_settle'"} {
		if _, err := e.store.DB().Exec("CREATE TRIGGER interrupt_settlement BEFORE " + point + " BEGIN SELECT RAISE(ABORT, 'interrupted'); END"); err != nil {
			t.Fatal(err)
		}
		if _, err := rail.CompleteRequest(t.Context(), input); err == nil {
			t.Fatalf("settlement succeeded during %s failure", point)
		}
		e.requirePending(t, 0, 0, 0)
		e.billingBalance(t, e.callerID, 9995)
		if _, err := e.store.DB().Exec("DROP TRIGGER interrupt_settlement"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := rail.CompleteRequest(t.Context(), input); err != nil {
		t.Fatal(err)
	}
	e.requirePending(t, 4, 0, 1)
	e.billingBalance(t, e.callerID, 9996)
}
