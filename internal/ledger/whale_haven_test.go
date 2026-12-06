package ledger

import (
	"context"
	"errors"
	"testing"
)

func TestWhaleFeedAssetPurchaseSupportsGeneralAndGameWithoutCrossSpending(t *testing.T) {
	store := openLedgerTestStore(t)
	tx := beginLedgerTestTx(t, store.DB())
	ctx := context.Background()
	user, general := seedLedgerUser(t, tx, "whale-keeper")
	game, err := CreateUserAssetAccount(ctx, tx, user, Game, ledgerTestNow)
	if err != nil {
		t.Fatal(err)
	}
	generalExt, err := CodedAssetAccount(ctx, tx, "external", General)
	if err != nil {
		t.Fatal(err)
	}
	generalPlatform, err := CodedAssetAccount(ctx, tx, "platform", General)
	if err != nil {
		t.Fatal(err)
	}
	gamePlatform, err := CodedAssetAccount(ctx, tx, "platform", Game)
	if err != nil {
		t.Fatal(err)
	}

	fund, err := NewAdminUserAdjustment(Meta{mustLedgerID(t, "op_"), user, ledgerTestNow}, general.ID, generalExt.ID, AmountFromMilli(20_000_000), 0, Amount{}, "general funding")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = Apply(ctx, tx, fund); err != nil {
		t.Fatal(err)
	}

	// Game wallet is empty, so game feed purchase fails even though general wallet has 20,000 credits.
	gamePlan, err := NewWhaleFeedAssetPurchase(Meta{mustLedgerID(t, "op_"), user, ledgerTestNow}, game.ID, gamePlatform.ID, Game, AmountFromMilli(10_000_000))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = Apply(ctx, tx, gamePlan); !errors.Is(err, ErrInsufficientBalance) {
		t.Fatalf("expected insufficient game balance, got %v", err)
	}

	// General feed purchase (chazuke) spends exact 20,000,000 milli from General wallet.
	genPlan, err := NewWhaleFeedAssetPurchase(Meta{mustLedgerID(t, "op_"), user, ledgerTestNow}, general.ID, generalPlatform.ID, General, AmountFromMilli(20_000_000))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = Apply(ctx, tx, genPlan); err != nil {
		t.Fatalf("general feed purchase failed: %v", err)
	}
	afterGen, err := UserAccount(ctx, tx, user)
	if err != nil || afterGen.Balance.Decimal() != "0" {
		t.Fatalf("expected 0 general balance after exact purchase, got %+v, %v", afterGen, err)
	}

	if _, err := NewWhaleFeedAssetPurchase(Meta{mustLedgerID(t, "op_"), user, ledgerTestNow}, general.ID, generalPlatform.ID, SketchPaper, AmountFromMilli(1000)); !errors.Is(err, ErrInvalidPlan) {
		t.Fatalf("expected ErrInvalidPlan for non-credit asset, got %v", err)
	}
}
