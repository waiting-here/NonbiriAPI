package charity

import (
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/claim"
	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

func TestDonorDeletionDistinguishesPostedAndInFlightRewards(t *testing.T) {
	e := newCharityTestEnv(t)
	rail := e.billingRail(t)
	ctx := t.Context()
	start := func() (string, claim.Handle) {
		t.Helper()
		request := e.billingRequest(t, rail, e.requestModel, 2400, 1)
		handle := e.billingDispatch(t, rail, request.ID, 1)
		if err := rail.MarkResponseStarted(ctx, handle); err != nil {
			t.Fatal(err)
		}
		return request.ID, handle
	}
	finish := func(request string, handle claim.Handle, want claim.RewardState) {
		t.Helper()
		attempt, err := rail.CompleteAttempt(ctx, handle, claim.AttemptOutcome{
			Kind: claim.ResultResponse, UpstreamStatus: 200, ProtocolSuccess: true,
			ResponseStarted: true, Usage: contract.Usage{Present: true},
		})
		if err != nil || attempt.RewardState != want || attempt.RewardActualMilli != 1250 {
			t.Fatalf("expected %s reward, got %s, %d, %v", want, attempt.RewardState, attempt.RewardActualMilli, err)
		}
		if _, err := rail.CompleteRequest(ctx, claim.CompleteRequestInput{
			RequestID: request, Caller: claim.CallerResult{Class: claim.ResultSuccess, Status: 200},
			Disposition: claim.AccountingCommit, ActualChargeMilli: 2400,
		}); err != nil {
			t.Fatal(err)
		}
	}

	first, paid := start()
	finish(first, paid, claim.RewardPosted)
	e.billingBalance(t, e.donorID, 11250)
	second, waiting := start()
	tx := beginTestTx(t, e.store.DB())
	if err := rail.PrepareAccountDeletion(ctx, tx, e.donorID, charityTestNow+30); err != nil {
		t.Fatal(err)
	}
	if err := e.donation.PrepareAccountDeletion(ctx, tx, e.donorID, charityTestNow+30); err != nil {
		t.Fatal(err)
	}
	deleteBillingIdentity(t, tx, e.donorID)
	commitTestTx(t, tx)

	// A retry observes the earlier payment. A later response on the same key
	// cannot post to the deleted donor or count as a second paid reward.
	finish(first, paid, claim.RewardPosted)
	finish(second, waiting, claim.RewardReceiverDeleted)
	e.billingBalance(t, e.callerID, 5200)
	tx = beginTestTx(t, e.store.DB())
	defer tx.Rollback()
	var linked, postings int
	if err := tx.QueryRow(`SELECT
 (SELECT count(*) FROM dispatch_claims WHERE receiver_user_id IS NOT NULL),
 (SELECT count(*) FROM credit_operations WHERE kind='donor_reward' AND donation_credit_user_id IS NULL)`).Scan(&linked, &postings); err != nil || linked != 0 || postings != 1 {
		t.Fatalf("receiver links=%d, deidentified postings=%d, err=%v", linked, postings, err)
	}
	export, err := e.service.ExportConsumerTx(ctx, tx, e.callerID, charityTestNow+31, 10)
	if err != nil || export.RequestCount != "2" || export.Charged != "4.8" || export.DonorReward != "1.25" {
		t.Fatalf("consumer settlement after donor deletion: %+v, %v", export, err)
	}
}
