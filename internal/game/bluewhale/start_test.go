package bluewhale

import (
	"errors"
	"reflect"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/game"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/replay"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
)

func TestUnquotedStartCanOnlyRecoverReleasedReceipt(t *testing.T) {
	f := newFixture(t)
	input := StartRequest{Mode: "express"}
	const key = "old-page-lost-start-response"
	if _, err := f.s.Start(f.ctx, f.user, input, key); !errors.Is(err, ErrRulesChanged) {
		t.Fatal("accepted unquoted start", err)
	}
	if a, b := f.balances(); a != 100000 || b != 3000 {
		t.Fatal("unquoted start changed assets", a, b)
	}
	original, err := f.start("express", "ticket-before-game-upgrade")
	if err != nil {
		t.Fatal(err)
	}
	// Preserve the exact released digest for an A0 start whose response was lost.
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	actor := startActor(f.user)
	digest, err := idempotency.RequestDigest(idempotency.DigestInput{
		ActorScopeHash: actor, Method: "POST", Route: "/api/games/bluewhale/sessions", Body: []byte(`{"mode":"express"}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	decision, err := idempotency.Begin(f.ctx, tx, idempotency.BeginInput{Scope: idempotency.ScopeControlMutation, ActorHash: actor, Key: key, RequestHash: digest, DecisionNow: 100})
	if err != nil || decision.Kind != idempotency.Proceed {
		t.Fatal(decision.Kind, err)
	}
	if err = idempotency.Complete(f.ctx, tx, decision, 201, game.ConfigJSON(map[string]string{"id": original.ID})); err != nil {
		t.Fatal(err)
	}
	if err = CloseVoyageForRulesChangeTx(f.ctx, tx, f.s.finance, f.user, original.ID, 110); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	f.now.Add(11000)
	v, err := f.s.Start(f.ctx, f.user, input, key)
	if err != nil || v.ID != original.ID || v.Status != "cancelled" || v.ClosureReason != "rules_changed" {
		t.Fatal("lost original receipt", v, err)
	}
	if _, err = f.start("express", key); !errors.Is(err, idempotency.ErrConflict) {
		t.Fatal("unquoted receipt accepted a new quote", err)
	}
	input.Challenge = 1
	if _, err = f.s.Start(f.ctx, f.user, input, key); !errors.Is(err, idempotency.ErrConflict) {
		t.Fatal("old digest ignored challenge", err)
	}
	if a, b := f.balances(); a != 100000 || b != 3000 {
		t.Fatal("receipt charged twice", a, b)
	}
	f.checkRows(0)
}

func TestReplaceSealedDiveIsPartOfNewTicket(t *testing.T) {
	f := newFixture(t)
	who := Identity{UserID: f.user}
	v, err := f.start("voyage", "seal-this-standard-voyage")
	if err != nil {
		t.Fatal(err)
	}
	f.result(replay.Result{Won: true, Score: 1200, Ticks: 600, Snapshot: []byte(`{"phase":"won"}`)})
	if _, err = f.s.Checkpoint(f.ctx, who, v.ID, pickBody); err != nil {
		t.Fatal(err)
	}
	f.result(replay.Result{Score: 3100, Ticks: 1200, Progress: &replay.Milestone{Progress: 9, Score: 3000, Ticks: 1180}, Snapshot: []byte(`{"phase":"pick"}`)})
	v, err = f.s.Seal(f.ctx, who, v.ID, pickBody)
	if err != nil || v.Mode != "endless" || v.Segment != 1 || v.Mark == nil || !v.Mark.Live || !v.FirstClear {
		t.Fatal("sealed dive", v, err)
	}
	before, err := f.s.State(f.ctx, who)
	if err != nil {
		t.Fatal(err)
	}
	general, gameBalance := f.balances()
	if general != 1099000 || gameBalance != 0 {
		t.Fatal(general, gameBalance)
	}
	f.checkRows(1)
	const key = "start-over-after-confirming-save"
	price := "5"
	input := StartRequest{Mode: "voyage", ExpectedPrice: &price, Replace: &Replacement{ID: v.ID, Segment: v.Segment}}
	reject := func(req StartRequest, want error) {
		t.Helper()
		if _, err := f.s.Start(f.ctx, f.user, req, key); !errors.Is(err, want) {
			t.Fatalf("got %v, want %v", err, want)
		}
	}
	unchanged := func() {
		t.Helper()
		after, err := f.s.State(f.ctx, who)
		if err != nil || !reflect.DeepEqual(before, after) {
			t.Fatal("save or progress changed on rejection", after, err)
		}
		if a, b := f.balances(); a != general || b != gameBalance {
			t.Fatal("assets changed on rejection", a, b)
		}
		if b := boardFor(t, f, "endless", "0", "all"); len(b.Rows) != 1 || !b.Rows[0].Live {
			t.Fatal("lost live mark", b)
		}
		f.checkRows(1)
	}
	f.exec(`UPDATE site_config SET value='5001' WHERE key='game_bluewhale_price_milli'`)
	reject(input, ErrTicketPriceIncreased)
	f.exec(`UPDATE maintenance_state SET enabled=1 WHERE id=1`)
	reject(input, resources.ErrMaintenance)
	f.exec(`UPDATE maintenance_state SET enabled=0 WHERE id=1`)
	f.exec(`UPDATE site_config SET value='0' WHERE key='game_bluewhale_enabled'`)
	reject(input, ErrDisabled)
	f.exec(`UPDATE site_config SET value='1' WHERE key='game_bluewhale_enabled'`)
	other := input
	other.Challenge = 2
	reject(other, ErrInvalid)
	unchanged()

	// The old reservation and live rank have already been closed when
	// charging the new ticket fails. They must return together.
	f.exec(`UPDATE site_config SET value='1100000' WHERE key='game_bluewhale_price_milli'`)
	price = "1100"
	reject(input, ledger.ErrInsufficientBalance)
	unchanged()

	f.exec(`UPDATE site_config SET value='4125' WHERE key='game_bluewhale_price_milli'`)
	price = "5"
	for i := 1; i < game.FishingStartsPerMinute; i++ {
		r, _, err := f.s.limiter.Reserve(f.user)
		if err != nil {
			t.Fatal(err)
		}
		r.Commit()
	}
	reject(input, game.ErrStartRateLimited)
	unchanged()
	f.now.Add(61000)
	next, err := f.s.Start(f.ctx, f.user, input, key)
	if err != nil || next.ID == v.ID || next.Payment.General != "4.125" || next.Status != "playing" {
		t.Fatal("lower quote", next, err)
	}
	f.exec(`UPDATE site_config SET value='9999' WHERE key='game_bluewhale_price_milli'`)
	if again, err := f.s.Start(f.ctx, f.user, input, key); err != nil || again.ID != next.ID || again.Payment != next.Payment {
		t.Fatal("receipt changed", again, err)
	}
	other = input
	other.Replace = nil
	reject(other, idempotency.ErrConflict)
	other.Replace = &Replacement{ID: v.ID, Segment: v.Segment + 1}
	reject(other, idempotency.ErrConflict)
	price = "4.125"
	reject(input, idempotency.ErrConflict)
	if a, b := f.balances(); a != general-4125 || b != 0 {
		t.Fatal("charged more than once", a, b)
	}
	old, err := f.s.Abandon(f.ctx, who, v.ID)
	if err != nil || old.Status != "abandoned" || old.Mark == nil || old.Mark.Live || old.Reward != "1000" || old.Standard == nil || old.Standard.Reward != "1" || !reflect.DeepEqual(*old.Progress, before.Progress) {
		t.Fatal("replacement lost paid milestones", old, err)
	}
	if b := boardFor(t, f, "endless", "0", "all"); len(b.Rows) != 1 || b.Rows[0].Live {
		t.Fatal("old rank still live", b)
	}
	f.checkRows(3)
}

func TestReplacementNeedsCurrentOwnedSaveInSameSlot(t *testing.T) {
	f := newFixture(t)
	who := Identity{UserID: f.user}
	other := addTestPlayer(t, f, "other-skipper", "other-skipper")
	old, err := f.start("express", "first-express-ticket-quoted")
	if err != nil {
		t.Fatal(err)
	}
	f.result(replay.Result{Score: 100, Ticks: 45, Snapshot: []byte(`{"phase":"pick"}`)})
	if _, err = f.s.Seal(f.ctx, who, old.ID, pickBody); err != nil {
		t.Fatal(err)
	}
	zero := "0"
	f.exec(`UPDATE site_config SET value='0' WHERE key='game_bluewhale_price_milli'`)
	input := StartRequest{Mode: "express", ExpectedPrice: &zero, Replace: &Replacement{ID: old.ID, Segment: 0}}
	const key = "replace-outdated-save-at-no-cost"
	conflict := func(user int64, request StartRequest) {
		t.Helper()
		if _, err := f.s.Start(f.ctx, user, request, key); !errors.Is(err, ErrConflict) {
			t.Fatal(user, request, err)
		}
	}
	conflict(other, input)
	wrongSlot := input
	wrongSlot.Mode = "voyage"
	conflict(f.user, wrongSlot)
	if _, err = f.s.Resume(f.ctx, who, old.ID, "resume-in-another-window"); err != nil {
		t.Fatal(err)
	}
	conflict(f.user, input)
	newer, err := f.s.Seal(f.ctx, who, old.ID, pickBody)
	if err != nil || newer.Segment != 1 {
		t.Fatal(newer, err)
	}
	conflict(f.user, input)
	input.Replace.Segment = newer.Segment
	if _, err = f.s.Abandon(f.ctx, who, old.ID); err != nil {
		t.Fatal(err)
	}
	conflict(f.user, input)
	input.Replace = nil
	fresh, err := f.s.Start(f.ctx, f.user, input, key)
	if err != nil || fresh.Payment.General != "0" || fresh.Payment.Game != "0" {
		t.Fatal(fresh, err)
	}
	if _, err = f.s.Seal(f.ctx, who, fresh.ID, pickBody); err != nil {
		t.Fatal(err)
	}
	input.Replace = &Replacement{ID: old.ID, Segment: 0}
	if _, err = f.s.Start(f.ctx, f.user, input, key+"-new"); !errors.Is(err, ErrConflict) {
		t.Fatal("replaced another save", err)
	}
	state, err := f.s.State(f.ctx, who)
	if err != nil || len(state.Sealed) != 1 || state.Sealed[0].ID != fresh.ID {
		t.Fatal(state, err)
	}
}
