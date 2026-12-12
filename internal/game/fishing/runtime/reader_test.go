package runtime

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestFishingStateAndRecoveryReadsWhileWriterHeld(t *testing.T) {
	f := newGameFixture(t, &scriptedSource{})
	user := f.seedUser("reader", fixtureFunding)
	tx, err := f.database.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	if _, err = f.service.FishingState(ctx, user); err != nil {
		t.Fatal(err)
	}
	if _, err = f.service.FishingLeaderboard(ctx, user, "single"); err != nil {
		t.Fatal(err)
	}
	if err = f.service.validateFishingRecoveryState(ctx); err != nil {
		t.Fatal(err)
	}
	if n := f.store.ReadDB().Stats().InUse; n != 0 {
		t.Fatalf("reader retained: %d", n)
	}
}

func TestFishingBatchVisibilityAndReturnsExpireBeforeCleanup(t *testing.T) {
	f := newGameFixture(t, nil)
	ctx := t.Context()
	user := f.seedUser("expiry", fixtureFunding)
	pondPublic(t, f, user, true)
	first := pondCatch(t, f, user, 801, 0)
	f.clock.Add(60)
	second := pondCatch(t, f, user, 802, 1)
	check := func(id string, length int) {
		t.Helper()
		state, err := f.service.FishingState(ctx, user)
		if err != nil || state.Unrevealed == nil || state.Unrevealed.BatchID != id || state.HasMoreUnrevealed != (length > 1) {
			t.Fatalf("state at %d: %+v err=%v", f.clock.Load(), state, err)
		}
		tx, err := f.store.ReadDB().Begin()
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		home, err := f.service.ModuleHomeSummaryTx(ctx, tx, user)
		if err != nil || len(home.PendingResults) != length || home.PendingResults[0].ResourceID != id {
			t.Fatalf("home at %d: %+v err=%v", f.clock.Load(), home, err)
		}
	}
	f.clock.Store(first.SettledAt + 30*86400 - 1)
	check(first.BatchID, 2)
	f.clock.Add(1)
	check(second.BatchID, 1)
	if err := f.service.AcknowledgeFishing(ctx, user, first.BatchID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("ack of expired catch: %v", err)
	}
	if _, _, err := f.service.RecoverFishing(ctx, RecoverInput{UserID: user, BatchID: first.BatchID, IdempotencyKey: validTestKey(803)}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("recovery of expired catch: %v", err)
	}
	if _, err := f.service.ReturnPondOutcome(ctx, user, first.BatchID, 0); !errors.Is(err, ErrNotFound) {
		t.Fatalf("single return of expired catch: %v", err)
	}
	if _, err := f.service.ReturnPondBatch(ctx, user, first.BatchID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("batch return of expired catch: %v", err)
	}
	if f.scalar("SELECT count(*) FROM game_fishing_batches WHERE id=? AND revealed_at IS NULL", first.BatchID) != 1 ||
		f.scalar("SELECT item_count FROM game_fishing_pond_queue_state WHERE id=1") != 0 ||
		f.scalar("SELECT count(*) FROM game_fishing_pond_totals WHERE user_id=? AND board='gifts'", user) != 0 ||
		f.scalar("SELECT item_count FROM game_fishing_pond_totals WHERE user_id=? AND board='cleanup'", user) != 2 {
		t.Fatal("expired catch changed the acknowledgement, gift queue or counters")
	}
	receipt := pondReturn(t, f, user, second, 0)
	if got, err := f.service.ReturnPondBatch(ctx, user, second.BatchID); err != nil || len(got.Receipts) != 1 || got.Receipts[0] != receipt {
		t.Fatal(got, err)
	}
	if err := f.service.AcknowledgeFishing(ctx, user, second.BatchID); err != nil {
		t.Fatal(err)
	}
	if state, err := f.service.FishingState(ctx, user); err != nil || state.Unrevealed != nil || state.HasMoreUnrevealed {
		t.Fatal(state, err)
	}
	f.clock.Store(second.SettledAt + 30*86400)
	if _, err := f.service.ReturnPondBatch(ctx, user, second.BatchID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("return extended the batch lifetime: %v", err)
	}
	if f.scalar("SELECT item_count FROM game_fishing_pond_queue_state WHERE id=1") != 1 {
		t.Fatal("expiring the catch removed or duplicated its existing gift")
	}
}

func TestFishingPendingRecoveryStartsTheWindowOnSettlement(t *testing.T) {
	f := newGameFixture(t, nil)
	ctx := t.Context()
	user := f.seedUser("long-pending", fixtureFunding)
	f.service.beforeSettlement = func(string) error { return errInjected }
	_, pending, err := f.service.StartFishing(ctx, quotedStart(user, "worm", 1, validTestKey(804)))
	if err != nil || pending == nil {
		t.Fatal(pending, err)
	}
	if _, err = f.database.Exec(`UPDATE game_fishing_batches SET attempt_count=10,next_attempt_at=NULL,last_error_class='settlement_failed',retry_exhausted=1 WHERE id=? AND state='reserved'`, pending.BatchID); err != nil {
		t.Fatal(err)
	}
	f.clock.Add(31 * 86400)
	if state, err := f.service.FishingState(ctx, user); err != nil || state.SettlementPending == nil || !state.SettlementPending.RetryExhausted {
		t.Fatal(state, err)
	}
	f.service.beforeSettlement = nil
	recover := RecoverInput{UserID: user, BatchID: pending.BatchID, IdempotencyKey: validTestKey(805)}
	done, next, err := f.service.RecoverFishing(ctx, recover)
	if err != nil || done == nil || next != nil || done.SettledAt != f.clock.Load() {
		t.Fatal(done, next, err)
	}
	f.clock.Add(86400 - 1)
	if got, _, err := f.service.RecoverFishing(ctx, recover); err != nil || got == nil || !got.IdempotentReplay || got.BatchID != done.BatchID {
		t.Fatal(got, err)
	}
	f.clock.Store(done.SettledAt + 30*86400 - 1)
	if state, err := f.service.FishingState(ctx, user); err != nil || state.Unrevealed == nil || state.Unrevealed.BatchID != done.BatchID {
		t.Fatal(state, err)
	}
	f.clock.Add(1)
	if state, err := f.service.FishingState(ctx, user); err != nil || state.Unrevealed != nil {
		t.Fatal(state, err)
	}
}
