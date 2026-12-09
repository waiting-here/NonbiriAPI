package duel_test

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/game/duel"
	"github.com/waiting-here/NonbiriAPI/internal/game/likes"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/likeshistory"
	"github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.1/likeshistory/presets"
)

func retireFixture(t *testing.T, f *fixture, rules duel.Rules) {
	t.Helper()
	tx, err := f.db.BeginTx(f.ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err := duel.RetireLikesRecords(f.ctx, tx, rules, f.options.Finance, f.clock.Load(), true); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func TestSavedLegacyCatalogSupportsRecoveryHistoryAndArchival(t *testing.T) {
	current, err := likeshistory.NewRules()
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := presets.Legacy.Public("quick")
	if err != nil {
		t.Fatal(err)
	}
	legacy, err := current.ResolveCatalog("quick", snapshot.ContentHash)
	if err != nil {
		t.Fatal(err)
	}
	f := adminFixture(t, "likes", legacy)
	state := f.matched()
	f.action(0, state, basicPlan)
	f.action(1, state, basicPlan)
	f.s.Close()
	retireFixture(t, f, current)
	currentRuntime, err := likes.NewRules()
	if err != nil {
		t.Fatal(err)
	}
	f.rules, f.options.Rules = currentRuntime, currentRuntime
	f.s, err = duel.New(f.options)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.s.ValidatePersistedState(f.ctx); err != nil {
		t.Fatal("old snapshot rejected before recovery", err)
	}
	if _, err := f.s.RecoverBeforeListenAt(f.ctx, 100, 100, time.Now().Add(2*time.Second)); err != nil {
		t.Fatal(err)
	}
	result := f.read(0).LatestResult
	if result == nil || result.Reason != "server_restart" || result.OwnRefund.Game != "3" {
		t.Fatal("legacy cancellation/refund failed", result)
	}
	detail, err := f.s.HistoryDetail(f.ctx, f.identity(0), state.ID)
	if err != nil || detail.ContentHash != snapshot.ContentHash {
		t.Fatal("legacy history lost identity", err)
	}
	page, err := f.s.Rounds(f.ctx, f.identity(0), state.ID, duel.PageInput{}, false)
	if err != nil || len(page.Items) != 1 {
		t.Fatal("legacy round unreadable", err)
	}
	f.clock.Add(6)
	currentID := f.terminalMatch(true, 0)
	currentCatalog, err := current.Catalog("quick")
	if err != nil {
		t.Fatal(err)
	}
	exported, err := f.s.AdminExport(adminContext(), duel.AdminExportInput{Dataset: "recent"})
	if err != nil || len(exported.Items) != 4 || exported.NextCursor != nil {
		t.Fatal("mixed catalog export", len(exported.Items), err)
	}
	for i, id := range []string{state.ID, currentID} {
		var match duel.AdminMatch
		var round duel.AdminRound
		if json.Unmarshal(exported.Items[i*2], &match) != nil || json.Unmarshal(exported.Items[i*2+1], &round) != nil {
			t.Fatal("invalid mixed catalog export")
		}
		wantHash := snapshot.ContentHash
		if i == 1 {
			wantHash = currentCatalog.Hash
		}
		if match.MatchRef != id || round.MatchRef != id || match.Facts.ContentHash != wantHash || round.RoundNo != 1 {
			t.Fatal("export crossed match or catalog identity", i, match.MatchRef, round.MatchRef, match.Facts.ContentHash)
		}
	}
	f.ledger()
	// A supported hash does not authorize arbitrary saved catalog contents.
	if _, err := f.db.Exec(`UPDATE game_duel_catalogs SET catalog_json='{}' WHERE content_hash=?`, snapshot.ContentHash); err == nil {
		t.Fatal("catalog was mutable")
	}
	// Simulate a damaged file beyond the normal write API in this isolated DB.
	if _, err := f.db.Exec(`DROP TRIGGER game_duel_catalog_immutable`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`UPDATE game_duel_catalogs SET catalog_json='{}' WHERE content_hash=?`, snapshot.ContentHash); err != nil {
		t.Fatal(err)
	}
	if err := f.s.ValidatePersistedState(f.ctx); err == nil {
		t.Fatal("catalog corruption accepted")
	}
	encoded, err := legacy.Catalog("quick")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`UPDATE game_duel_catalogs SET catalog_json=? WHERE content_hash=?`, string(encoded.JSON), snapshot.ContentHash); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`CREATE TRIGGER game_duel_catalog_immutable BEFORE UPDATE ON game_duel_catalogs BEGIN SELECT RAISE(ABORT,'duel catalog immutable'); END`); err != nil {
		t.Fatal(err)
	}
	f.clock.Add(duel.RetentionSeconds)
	if _, err := f.s.Retain(f.ctx, f.clock.Load(), 100, time.Now().Add(2*time.Second)); err != nil {
		t.Fatal(err)
	}
	if err := f.s.ValidatePersistedState(f.ctx); err != nil {
		t.Fatal("legacy anonymous history rejected", err)
	}
	for _, test := range [][2]string{{"quick", "unknown"}, {"standard", snapshot.ContentHash}} {
		if _, err := current.ResolveCatalog(test[0], test[1]); err == nil {
			t.Fatal("unsupported rule identity accepted", test)
		}
	}
}

func TestPreviousLikesCatalogKeepsStoredDeadlineAndTwentySecondRounds(t *testing.T) {
	current, err := likeshistory.NewRules()
	if err != nil {
		t.Fatal(err)
	}
	previous, err := presets.Previous.Public("quick")
	if err != nil {
		t.Fatal(err)
	}
	historical, err := current.ResolveCatalog("quick", previous.ContentHash)
	if err != nil {
		t.Fatal(err)
	}
	f := newFixture(t, "likes", historical)
	state := f.matched()
	if state.Deadline == nil || *state.Deadline != 120 {
		t.Fatal("previous catalog changed initial timing", state.Deadline)
	}
	f.s.Close()
	f.rules, f.options.Rules = current, current
	f.s, err = duel.New(f.options)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.s.ValidatePersistedState(f.ctx); err != nil {
		t.Fatal("previous catalog rejected after upgrade", err)
	}
	active := f.read(0).Current
	if active == nil || active.Deadline == nil || *active.Deadline != 120 || active.ContentHash != previous.ContentHash {
		t.Fatal("stored deadline was rewritten", active)
	}
	f.action(0, *active, basicPlan)
	f.action(1, *active, basicPlan)
	settled := f.read(0).Current
	if settled == nil || settled.Phase != "settlement" {
		t.Fatal("historical settlement missing", settled)
	}
	f.clock.Store(*settled.Deadline)
	next := f.read(0).Current
	if next == nil || next.Phase != "plan" || next.Round != 2 || *next.Deadline != f.clock.Load()+20 {
		t.Fatal("previous catalog's next round changed timing", next)
	}
}

func TestPriorBalanceCatalogRecoversWithoutChangingGoldOrDeadline(t *testing.T) {
	current, err := likeshistory.NewRules()
	if err != nil {
		t.Fatal(err)
	}
	previous, err := presets.PriorBalance.Public("quick")
	if err != nil {
		t.Fatal(err)
	}
	prior, err := current.ResolveCatalog("quick", previous.ContentHash)
	if err != nil {
		t.Fatal(err)
	}
	f := newFixture(t, "likes", prior)
	active := f.matched()
	if active.Deadline == nil || *active.Deadline != 130 {
		t.Fatal("prior balance initial timing", active.Deadline)
	}
	f.s.Close()
	f.rules, f.options.Rules = current, current
	f.s, err = duel.New(f.options)
	if err != nil {
		t.Fatal(err)
	}
	if err = f.s.ValidatePersistedState(f.ctx); err != nil {
		t.Fatal("saved prior balance rejected", err)
	}
	restored := f.read(0).Current
	if restored == nil || restored.ContentHash != previous.ContentHash || *restored.Deadline != 130 {
		t.Fatal("saved identity changed", restored)
	}
	var view struct{ Players [2]struct{ Gold int64 } }
	if json.Unmarshal(restored.View, &view) != nil || view.Players[0].Gold != 120 || view.Players[1].Gold != 120 {
		t.Fatal("old gold reinterpreted", view)
	}
	f.action(0, *restored, basicPlan)
	f.action(1, *restored, basicPlan)
	settled := f.read(0).Current
	if settled == nil || settled.Phase != "settlement" {
		t.Fatal("saved rules did not settle")
	}
	f.clock.Store(*settled.Deadline)
	next := f.read(0).Current
	if next == nil || next.Round != 2 || *next.Deadline != f.clock.Load()+30 {
		t.Fatal("prior balance next round", next)
	}
}
