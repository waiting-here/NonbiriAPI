package bluewhale

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/replay"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

var pickBody = []byte(`{"width":800,"height":600,"commands":"AgA="}`)
var returnBody = []byte(`{"width":800,"height":600,"commands":"","retired":true}`)

// Stub only CPU-heavy combat. Tickets, reservations, rank writes, identity
// claims, independent receipts and user balances use real transactions.
func (f *fixture) result(result replay.Result) {
	f.s.verifyRun = func(context.Context, uint32, string, int, []byte, []byte, string) (replay.Result, error) {
		return result, nil
	}
}
func (f *fixture) exec(query string, args ...any) {
	f.t.Helper()
	if _, err := f.db.Exec(query, args...); err != nil {
		f.t.Fatal(err)
	}
}
func (f *fixture) checkRows(remain int) {
	f.t.Helper()
	if err := f.s.validate(f.ctx); err != nil {
		f.t.Fatal(err)
	}
	tx, err := f.db.Begin()
	if err != nil {
		f.t.Fatal(err)
	}
	defer tx.Rollback()
	outstanding, err := ledger.RecoverNonterminal(db.ActiveRecoveryContext(f.ctx), tx)
	if err != nil {
		f.t.Fatal(err)
	}
	rows := 0
	for _, r := range outstanding {
		rows += int(r.Rows.Big().Int64())
	}
	if rows != remain {
		f.t.Fatalf("remaining=%d, want %d", rows, remain)
	}
}

func TestStandardAndDiveIndependentCommitAndRecovery(t *testing.T) {
	f := newFixture(t)
	who := Identity{UserID: f.user}
	for _, mode := range []string{"voyage", "express", "escort", "bossrush", "endless"} {
		if _, e := f.startChallenge(mode, 1, "forged-challenge-start-01"); !errors.Is(e, ErrInvalid) {
			t.Fatal(mode, e)
		}
	}
	if _, e := f.start("endless", "forged-dive-start-direct"); !errors.Is(e, ErrInvalid) {
		t.Fatal(e)
	}
	v, e := f.start("voyage", "whale-standard-dive-01")
	if e != nil || v.EndlessReward != "1000" {
		t.Fatal(v, e)
	}
	f.checkRows(3)
	f.exec(`UPDATE site_config SET value='0' WHERE key IN ('game_bluewhale_endless_first_reward_milli','game_bluewhale_voyage_first_reward_milli')`)
	f.result(replay.Result{Won: true, Score: 1920, Ticks: 72001, Snapshot: []byte(`{"phase":"won"}`)})
	for range 2 {
		c, e := f.s.Checkpoint(f.ctx, who, v.ID, pickBody)
		if e != nil || c.Standard == nil || c.Standard.Reward != "1" || !c.Standard.FirstClear || !c.Standard.PersonalBest || c.Standard.ElapsedCentis != 120002 || c.Mode != "endless" || c.Segment != 1 {
			t.Fatal(c, e)
		}
	}
	f.checkRows(2)
	f.result(replay.Result{Score: 2020, Ticks: 82000, Progress: &replay.Milestone{Progress: 9, Score: 2000, Ticks: 81001}, Snapshot: []byte(`{"phase":"pick"}`)})
	f.exec(`CREATE TRIGGER interrupt_save BEFORE UPDATE OF status ON game_bluewhale_sessions WHEN NEW.status='sealed' BEGIN SELECT RAISE(ABORT,'save interrupted'); END`)
	if _, e = f.s.Seal(f.ctx, who, v.ID, pickBody); e == nil {
		t.Fatal("fault did not abort")
	}
	f.checkRows(2)
	state, e := f.s.State(f.ctx, who)
	if e != nil || state.Current == nil || state.Current.Standard == nil || len(state.Progress.Clears["endless"]) != 0 || len(state.Progress.Clears["voyage"]) != 1 {
		t.Fatal(state, e)
	}
	if general, _ := f.balances(); general != 99000 {
		t.Fatal(general)
	}
	f.exec(`DROP TRIGGER interrupt_save`)
	for range 2 {
		c, e := f.s.Seal(f.ctx, who, v.ID, pickBody)
		if e != nil || c.Status != "sealed" || !c.FirstClear || c.Reward != "1000" || c.Mark == nil || c.Mark.Score != 2000 || c.Mark.Centis != 135002 || !c.Mark.Live {
			t.Fatal(c, e)
		}
	}
	f.checkRows(1)
	old := 0
	if _, err := f.s.Abandon(f.ctx, Identity{UserID: f.user, Segment: &old}, v.ID); !errors.Is(err, ErrConflict) {
		t.Fatal("stale abandon", err)
	}
	f.now.Add(2 * 86400 * 1000)
	if _, e = f.s.Module().RecoverBeforeListen(f.ctx, f.now.Load()/1000, 10, time.Now().Add(time.Second)); e != nil {
		t.Fatal(e)
	}
	if _, e = f.start("voyage", "cannot-restart-standard"); !errors.Is(e, ErrConflict) {
		t.Fatal(e)
	}
	for range 2 {
		c, e := f.s.Resume(f.ctx, who, v.ID, "resume-whale-dive-after-two-days")
		if e != nil || c.Status != "playing" || c.Segment != 2 || len(c.SealedSnapshot) == 0 {
			t.Fatal(c, e)
		}
	}
	f.result(replay.Result{Returned: true, Score: 9020, Ticks: 123456, Progress: &replay.Milestone{Progress: 9, Score: 2000, Ticks: 81001}})
	for range 2 {
		c, e := f.s.Finish(f.ctx, who, v.ID, returnBody)
		if e != nil || c.Mark == nil || c.Mark.Live || c.Mark.Score != 2000 || c.Reward != "1000" || c.Standard == nil || c.Standard.Reward != "1" {
			t.Fatal(c, e)
		}
	}
	f.checkRows(0)
	if general, game := f.balances(); general != 1099000 || game != 0 {
		t.Fatal(general, game)
	}
	tx, e := f.db.Begin()
	if e != nil {
		t.Fatal(e)
	}
	defer tx.Rollback()
	rows, e := ledger.ExportUserEntries(f.ctx, tx, f.user, f.now.Load()/1000, 100)
	if e != nil || len(rows) != 6 {
		t.Fatal(rows, e)
	}
	ex, e := f.s.export(f.ctx, tx, f.user, f.now.Load()/1000, 100)
	if e != nil || len(ex.Sessions) != 1 || len(ex.Bests) != 4 || len(ex.Progress.Clears["endless"]) != 1 {
		t.Fatal(ex, e)
	}
	for _, b := range ex.Bests {
		if b.Live || b.AchievedAt != 100 {
			t.Fatal(b)
		}
	}
}

func TestFirstKingFromCommandsRepeatedUpgradeAndDiscard(t *testing.T) {
	f := newFixture(t)
	f.s.seed = func() (uint32, error) { return 42, nil }
	who := Identity{UserID: f.user}
	v, err := f.start("bossrush", "real-king-committed-commands")
	if err != nil {
		t.Fatal(err)
	}
	// Salvo, 886 stationary ticks, then choose two upgrades at intermission.
	body := []byte(`{"width":800,"height":600,"commands":"BAAAdgMAAAUA"}`)
	if _, err = f.s.Seal(f.ctx, who, v.ID, body); !errors.Is(err, ErrInvalid) {
		t.Fatal("impossible time", err)
	}
	f.now.Add(15000)
	v, err = f.s.Seal(f.ctx, who, v.ID, body)
	if err != nil || v.Mark == nil || v.Mark.Progress != 1 || v.Mark.Centis != 1477 || v.Mark.Build != "salvo" || !v.Mark.Live || v.Reward != "500" || !v.FirstClear {
		t.Fatal(v, err)
	}
	first := v.ID
	f.now.Add(601000)
	if _, err = f.s.Resume(f.ctx, who, first, "real-king-resume-after-upgrade"); err != nil {
		t.Fatal(err)
	}
	v, err = f.s.Seal(f.ctx, who, first, pickBody)
	if err != nil || v.Mark == nil || v.Mark.Progress != 1 || v.Mark.Centis != 1477 || !v.Mark.Live {
		t.Fatal(v, err)
	}
	for range 2 {
		v, err = f.s.Abandon(f.ctx, who, first)
		if err != nil || v.Mark == nil || v.Mark.Live || v.Status != "abandoned" {
			t.Fatal(v, err)
		}
	}
	var n, at int
	if err = f.db.QueryRow(`SELECT count(*),max(achieved_at) FROM game_bluewhale_bests WHERE user_id=? AND mode='bossrush'`, f.user).Scan(&n, &at); err != nil || n != 1 || at != 115 {
		t.Fatal(n, at, err)
	}
	if general, game := f.balances(); general != 598000 || game != 0 {
		t.Fatal(general, game)
	}
	f.checkRows(0)
}

func TestRepeatCheckpointReleasesUnusedCapacityAndZeroRewardUnlocks(t *testing.T) {
	f := newFixture(t)
	who := Identity{UserID: f.user}
	f.exec(`UPDATE site_config SET value='0' WHERE key IN ('game_bluewhale_price_milli','game_bluewhale_endless_first_reward_milli')`)
	f.result(replay.Result{Won: true, Score: 789, Ticks: 126, Snapshot: []byte(`{"phase":"won"}`)})
	for i, key := range []string{"repeat-checkpoint-start-1", "repeat-checkpoint-start-2"} {
		v, e := f.start("voyage", key)
		if e != nil {
			t.Fatal(e)
		}
		f.checkRows(1)
		c, e := f.s.Checkpoint(f.ctx, who, v.ID, pickBody)
		if e != nil || c.Standard == nil || c.Standard.FirstClear != (i == 0) {
			t.Fatal(c, e)
		}
		f.checkRows(0)
		if _, e = f.s.Abandon(f.ctx, who, v.ID); e != nil {
			t.Fatal(e)
		}
		f.now.Add(61000)
	}
	f.exec(`UPDATE site_config SET value='0' WHERE key='game_bluewhale_express_first_reward_milli'`)
	v, e := f.start("express", "zero-first-award-keeps-unlock")
	if e != nil {
		t.Fatal(e)
	}
	c, e := f.s.Finish(f.ctx, who, v.ID, returnBody)
	if e != nil || !c.FirstClear || c.Reward != "0" {
		t.Fatal(c, e)
	}
	if _, e = f.startChallenge("express", 1, "zero-award-next-challenge"); e != nil {
		t.Fatal(e)
	}
	if general, game := f.balances(); general != 101000 || game != 3000 {
		t.Fatal(general, game)
	}
}

func TestClosedDivePreservesTwoMilestonesAndReturnsLateReceipts(t *testing.T) {
	f := newFixture(t)
	who := Identity{UserID: f.user}
	v, err := f.start("voyage", "tide-cancel-voyage-ticket")
	if err != nil {
		t.Fatal(err)
	}
	// This ticket predates the rule change and is allowed to finish its standard segment.
	f.exec(`UPDATE game_bluewhale_sessions SET challenge=5 WHERE id=?`, v.ID)
	f.result(replay.Result{Won: true, Score: 1920, Ticks: 72001, BattleScore: 1600, Snapshot: []byte(`{"version":2,"mode":"voyage","phase":"won","score":1600,"ticks":72001,"voyage":{"seed":4294967295,"challenge":5,"standard":{"progress":4,"score":1920,"ticks":72001,"centis":120002}}}`)})
	v, err = f.s.Checkpoint(f.ctx, who, v.ID, pickBody)
	if err != nil || v.Standard == nil || !v.Standard.FirstClear {
		t.Fatal(v, err)
	}
	f.result(replay.Result{Score: 2020, Ticks: 82000, Progress: &replay.Milestone{Progress: 9, Score: 2000, Ticks: 81001, Centis: 135002}, Snapshot: []byte(`{"version":2,"mode":"endless","phase":"pick","score":2020,"ticks":82000,"voyage":{"seed":4294967295,"challenge":5,"standard":{"progress":4,"score":1920,"ticks":72001,"centis":120002},"milestone":{"progress":9,"score":2000,"ticks":81001,"centis":135002}}}`)})
	v, err = f.s.Seal(f.ctx, who, v.ID, pickBody)
	if err != nil || !v.FirstClear || v.Mark == nil || !v.Mark.Live {
		t.Fatal(v, err)
	}
	f.checkRows(1)
	// Resuming preserves the last confirmed deep checkpoint. Any local
	// moves recorded since then have not entered the authoritative state.
	v, err = f.s.Resume(f.ctx, who, v.ID, "old-deep-resume-before-rule-change")
	if err != nil || v.Status != "playing" || v.Segment != 2 {
		t.Fatal(v, err)
	}
	f.now.Add(2 * 86400 * 1000)
	tx, err := f.db.BeginTx(f.ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err = CloseVoyageForRulesChangeTx(f.ctx, tx, f.s.finance, f.user, v.ID, f.now.Load()/1000); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	retries := []func() (View, error){
		func() (View, error) { return f.s.Finish(f.ctx, who, v.ID, returnBody) },
		func() (View, error) { return f.s.Seal(f.ctx, who, v.ID, pickBody) },
		func() (View, error) { return f.s.Checkpoint(f.ctx, who, v.ID, pickBody) },
		func() (View, error) { return f.s.Resume(f.ctx, who, v.ID, "late-resume-after-upgrade") },
		func() (View, error) { return f.s.Abandon(f.ctx, who, v.ID) },
	}
	for _, request := range retries {
		got, err := request()
		if err != nil || got.Status != "returned" || got.ClosureReason != "rules_changed" || got.Standard == nil || got.Standard.Score != 1920 || got.Mark == nil || got.Mark.Live || got.Mark.Score != 2000 || !got.FirstClear {
			t.Fatal(got, err)
		}
	}
	f.checkRows(0)
	if general, game := f.balances(); general != 1099000 || game != 0 {
		t.Fatal(general, game)
	}
	state, err := f.s.stateWithPending(f.ctx, who, v.ID)
	if err != nil || state.PendingClosure == nil || state.PendingClosure.ID != v.ID || state.PendingClosure.Status != "returned" {
		t.Fatal("pending deep closure", state, err)
	}
	history, err := f.s.RuleClosures(f.ctx, f.user, "")
	if err != nil || len(history.Items) != 1 || history.Items[0].Status != "returned" || history.Items[0].ElapsedCentis != v.ElapsedCentis || history.Items[0].Standard == nil || history.Items[0].Mark == nil || history.Items[0].Mark.Live {
		t.Fatal("deep return receipt", history, err)
	}
	if err != nil || state.Current == nil || state.Current.Status != "returned" || len(state.Sealed) != 0 || len(state.Progress.Clears["voyage"]) != 1 || len(state.Progress.Clears["endless"]) != 1 {
		t.Fatal(state, err)
	}
	f.now.Add(30*86400*1000 - 1)
	for _, request := range retries {
		if got, err := request(); err != nil || got.ID != v.ID || got.Status != "returned" {
			t.Fatalf("early loss of rule-change receipt: %+v %v", got, err)
		}
	}
	f.now.Add(1)
	for _, request := range retries {
		if _, err := request(); !errors.Is(err, ErrNotFound) {
			t.Fatalf("rule-change receipt still readable before physical cleanup: %v", err)
		}
	}
	if general, game := f.balances(); general != 1099000 || game != 0 {
		t.Fatal(general, game)
	}
}

func TestSealedVoyageKeepsItsSaveAndExpiresOnlyAfterClosing(t *testing.T) {
	f := newFixture(t)
	who := Identity{UserID: f.user}
	v, err := f.start("express", "save-not-terminal-start")
	if err != nil {
		t.Fatal(err)
	}
	f.result(replay.Result{Score: 200, Ticks: 100, Snapshot: []byte(`{"phase":"pick"}`)})
	if saved, err := f.s.Seal(f.ctx, who, v.ID, pickBody); err != nil || saved.Status != "sealed" {
		t.Fatal(saved, err)
	}
	f.now.Add(31 * 86400 * 1000)
	const key = "resume-after-long-break"
	resumed, err := f.s.Resume(f.ctx, who, v.ID, key)
	if err != nil || resumed.Status != "playing" {
		t.Fatal(resumed, err)
	}
	if retry, err := f.s.Resume(f.ctx, who, v.ID, key); err != nil || retry.Segment != resumed.Segment {
		t.Fatal(retry, err)
	}
	closed, err := f.s.Abandon(f.ctx, who, v.ID)
	if err != nil || closed.Status != "abandoned" {
		t.Fatal(closed, err)
	}
	f.now.Add(30*86400*1000 - 1)
	if got, err := f.s.Abandon(f.ctx, who, v.ID); err != nil || got.ID != closed.ID || got.Status != closed.Status {
		t.Fatal(got, err)
	}
	f.now.Add(1)
	if _, err := f.s.Abandon(f.ctx, who, v.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired abandon still replays: %v", err)
	}
}

func TestRuleClosuresAcrossSealedSlotsAndActiveVoyage(t *testing.T) {
	f := newFixture(t)
	who := Identity{UserID: f.user}
	seal := func(mode string, level int) View {
		t.Helper()
		v, err := f.start(mode, "start-multiple-old-slots-"+mode)
		if err != nil {
			t.Fatal(err)
		}
		f.exec(`UPDATE game_bluewhale_sessions SET challenge=? WHERE id=?`, level, v.ID)
		f.result(replay.Result{Score: 200, Ticks: 100, Snapshot: []byte(`{"phase":"pick"}`)})
		v, err = f.s.Seal(f.ctx, who, v.ID, pickBody)
		if err != nil || v.Status != "sealed" {
			t.Fatal(v, err)
		}
		f.now.Add(61000)
		return v
	}
	paid := seal("express", 6)
	f.exec(`UPDATE site_config SET value='0' WHERE key='game_bluewhale_price_milli'`)
	free := seal("voyage", 9)
	f.now.Add(2 * 86400 * 1000)
	tx, err := f.db.BeginTx(f.ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for _, v := range []View{paid, free} {
		if err = CloseVoyageForRulesChangeTx(f.ctx, tx, f.s.finance, f.user, v.ID, f.now.Load()/1000); err != nil {
			t.Fatal(err)
		}
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	live, err := f.start("voyage", "current-unaffected-old-tide-control")
	if err != nil {
		t.Fatal(err)
	}
	f.exec(`UPDATE game_bluewhale_sessions SET challenge=4 WHERE id=?`, live.ID)
	noPending, err := f.s.State(f.ctx, who)
	if err != nil || noPending.PendingClosure != nil || noPending.Current == nil || noPending.Current.ID != live.ID || noPending.Current.Challenge != 4 {
		t.Fatal(noPending, err)
	}
	history, err := f.s.RuleClosures(f.ctx, f.user, "")
	rows := history.Items
	if err != nil || len(rows) != 2 ||
		rows[0].ID != paid.ID || rows[0].Payment != (game.Payment{Game: "3", General: "2"}) ||
		rows[1].ID != free.ID || rows[1].Payment != (game.Payment{Game: "0", General: "0"}) {
		t.Fatal(rows, err)
	}
	for _, v := range rows {
		st, err := f.s.stateWithPending(f.ctx, who, v.ID)
		if err != nil || st.PendingClosure == nil || st.PendingClosure.ID != v.ID || st.PendingClosure.ClosureReason != "rules_changed" || st.PendingClosure.Payment != v.Payment || st.Current == nil || st.Current.ID != live.ID || len(st.Sealed) != 0 {
			t.Fatal(st, err)
		}
	}
	plan, err := f.db.QueryContext(f.ctx, "EXPLAIN QUERY PLAN "+closureHistorySQL+closureOrder, f.user, 0)
	if err != nil {
		t.Fatal(err)
	}
	indexed := false
	for plan.Next() {
		var id, parent, unused int
		var detail string
		if err = plan.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		t.Log(detail)
		indexed = indexed || strings.Contains(detail, "idx_bluewhale_recent (user_id=? AND terminal_at>?)")
	}
	if err := plan.Err(); err != nil {
		t.Fatal(err)
	}
	plan.Close()
	if !indexed {
		t.Fatal("refund history must be restricted to the owner's retained terminal window")
	}
	if general, g := f.balances(); general != 100000 || g != 3000 {
		t.Fatal(general, g)
	}
	// Another legitimate account owns no cancellation receipts.
	f.exec(`INSERT INTO users(discord_id,username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
 SELECT 'receipt-other','other',donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at FROM users WHERE id=?`, f.user)
	var other int64
	if err = f.db.QueryRow(`SELECT id FROM users WHERE discord_id='receipt-other'`).Scan(&other); err != nil {
		t.Fatal(err)
	}
	if items, err := f.s.RuleClosures(f.ctx, other, ""); err != nil || len(items.Items) != 0 {
		t.Fatal(items, err)
	}
	// Multiple test releases may close more than one page within 30 days;
	// all synthetic tickets share a terminal second to exercise the tie key.
	for range 20 {
		id, err := db.GenerateOpaqueID("bw_")
		if err != nil {
			t.Fatal(err)
		}
		f.exec(`INSERT INTO game_bluewhale_sessions(id,user_id,mode,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,ledger_rows_remaining,created_at,expires_at,terminal_at,closure_reason) VALUES(?,?,'escort',1,'cancelled',0,0,0,0,zeroblob(16),10,86500,?,'rules_changed')`, id, f.user, f.now.Load()/1000)
	}
	first, e := f.s.RuleClosures(f.ctx, f.user, "")
	if e != nil || len(first.Items) != 20 || first.NextCursor == nil {
		t.Fatal(first, e)
	}
	last, e := f.s.RuleClosures(f.ctx, f.user, *first.NextCursor)
	if e != nil || len(last.Items) != 2 || last.NextCursor != nil {
		t.Fatal(last, e)
	}
	ids := map[string]bool{}
	for _, item := range append(first.Items, last.Items...) {
		if ids[item.ID] {
			t.Fatal("duplicate page item", item.ID)
		}
		ids[item.ID] = true
	}
	if seen, e := f.s.RuleClosures(f.ctx, other, *first.NextCursor); e != nil || len(seen.Items) != 0 {
		t.Fatal(seen, e)
	}
	f.now.Add(retentionSeconds * 1000)
	if items, err := f.s.RuleClosures(f.ctx, f.user, ""); err != nil || len(items.Items) != 0 {
		t.Fatal(items, err)
	}
}

func TestRulesChangeClosesDiveBeforeFirstVoluntarySeal(t *testing.T) {
	f := newFixture(t)
	f.s.seed = func() (uint32, error) { return 42, nil }
	v, e := f.start("voyage", "rules-change-standard-checkpoint")
	if e != nil {
		t.Fatal(e)
	}
	// Use the released seed 42 checkpoint's settlement fields, independent
	// of the current engine's resume format and command sequence.
	f.result(replay.Result{Won: true, Score: 413380, BattleScore: 410260, Ticks: 97301, SegmentTicks: 97301,
		Snapshot: []byte(`{"version":2,"phase":"won","mode":"voyage","score":410260,"ticks":97301,"voyage":{"seed":42,"challenge":0,"standard":{"progress":4,"score":413380,"ticks":97301,"centis":162168}}}`)})
	f.now.Add(2000000)
	who := Identity{UserID: f.user}
	v, e = f.s.Checkpoint(f.ctx, who, v.ID, pickBody)
	if e != nil || v.Mode != "endless" || v.Standard == nil || v.Mark != nil || v.Segment != 1 {
		t.Fatal(v, e)
	}
	score, elapsed, standard := v.Score, v.ElapsedCentis, *v.Standard
	beforeGeneral, beforeGame := f.balances()
	tx, e := f.db.Begin()
	if e != nil {
		t.Fatal(e)
	}
	defer tx.Rollback()
	if e = CloseVoyageForRulesChangeTx(f.ctx, tx, f.s.finance, f.user, v.ID, f.now.Load()/1000); e != nil {
		t.Fatal(e)
	}
	if e = tx.Commit(); e != nil {
		t.Fatal(e)
	}
	if v, e = f.s.Finish(f.ctx, who, v.ID, returnBody); e != nil || v.Status != "returned" || v.ClosureReason != "rules_changed" || v.Score != score || v.ElapsedCentis != elapsed || v.Standard == nil || *v.Standard != standard || v.Mark != nil || v.Reward != "0" {
		t.Fatal(v, e)
	}
	if g, b := f.balances(); g != beforeGeneral || b != beforeGame {
		t.Fatal("entry refunded or unearned award paid", g, b)
	}
	f.checkRows(0)
}
