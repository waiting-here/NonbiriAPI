package migration

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/big"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	builtinfinance "github.com/waiting-here/NonbiriAPI/internal/game/builtin/finance"
	"github.com/waiting-here/NonbiriAPI/internal/game/finance"
	"github.com/waiting-here/NonbiriAPI/internal/game/ranking"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	legacyddl "github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.1/ddl"
)

func TestSchema63ClosesUnfinishedVoyagesAndRefundsOnce(t *testing.T) {
	ctx := t.Context()
	path, vault := bootstrapTestPath(t, "tide.sqlite"), bootstrapTestVault(t)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	dbtest.RestoreSchema63Fixture(t, store.DB())
	assertRetainedManifest(t, store.DB(), legacyddl.Schema63ManifestHash)
	mustExec(t, store.DB(), `UPDATE site_config SET value='0',updated_at=88 WHERE key='game_bluewhale_express_first_reward_a8_milli';
 UPDATE site_config SET value='4521001',updated_at=95 WHERE key='game_bluewhale_voyage_first_reward_a8_milli';
 DELETE FROM site_config WHERE key='game_bluewhale_endless_first_reward_a8_milli'`)
	mustExec(t, store.DB(), `INSERT OR REPLACE INTO worker_checkpoints(worker_key,cursor_text,generation,attempt_count,next_attempt_at,last_error_class,last_success_at,updated_at)
      VALUES('lifecycle_retention_v1','[{"domain":"governance","code":"invariant_violation"},{"domain":"bidding","code":"deadline_exceeded"}]',9,2,180,'invariant_violation',100,120)`)
	insertVoyageUser(t, store.DB())
	const user = 91
	const sealed = "bw_AAAAAAAAAAAAAAAAAAAAAA"
	tx, err := store.DB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	fundBlueWhaleWallets(t, tx, user)
	startPaidVoyage(t, tx, user, sealed)
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	mustExec(t, store.DB(), `UPDATE game_bluewhale_sessions SET status='sealed',sealed_snapshot='{}',sealed_at=110 WHERE id=?`, sealed)
	mustExec(t, store.DB(), `INSERT INTO game_bluewhale_sessions(id,user_id,mode,challenge,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,ledger_rows_remaining,created_at,expires_at,sealed_snapshot,sealed_at,terminal_at)
 VALUES('bw_BBBBBBBBBBBBBBBBBBBBBQ',91,'escort',0,42,'playing',0,0,0,0,zeroblob(16),100,86500,NULL,NULL,NULL),
 ('bw_CCCCCCCCCCCCCCCCCCCCCg',91,'express',4,42,'sealed',0,0,0,0,zeroblob(16),100,86500,'{}',120,NULL),
 ('bw_DDDDDDDDDDDDDDDDDDDDDw',91,'voyage',9,42,'completed',0,0,0,0,zeroblob(16),100,86500,NULL,NULL,125)`)
	mustExec(t, store.DB(), `INSERT INTO game_bluewhale_bests(rank_seq,user_id,session_id,mode,lane,neg_challenge,neg_progress,overloads,loss_tenths,elapsed_centis,neg_score,build,live,previous,achieved_at)
 VALUES(991,91,'bw_DDDDDDDDDDDDDDDDDDDDDw','voyage',9,-9,-1,0,0,15000,-55000,'',0,-1,125)`)
	if _, err = store.DB().Exec(`UPDATE game_bluewhale_sessions SET challenge=11 WHERE id=?`, sealed); err == nil {
		t.Fatal("released fixture already accepted A11")
	}
	if err = store.Close(); err != nil {
		t.Fatal(err)
	}
	// The active page can already have closed before a bad sealed dive is
	// encountered. The entire batch, schema and wallets must roll back.
	openSource := func() *sql.DB {
		database, e := sql.Open("sqlite", path)
		if e != nil {
			t.Fatal(e)
		}
		return database
	}
	source := openSource()
	mustExec(t, source, `UPDATE game_bluewhale_sessions SET mode='endless' WHERE id=?`, sealed)
	if err := source.Close(); err != nil {
		t.Fatal(err)
	}
	bad := databaseChecksum(t, path)
	if _, e := Run(ctx, path, vault, Options{Apply: true}); e == nil || databaseChecksum(t, path) != bad {
		t.Fatal("unbound dive accepted or partial closure committed", e)
	}
	source = openSource()
	mustExec(t, source, `UPDATE game_bluewhale_sessions SET mode='voyage' WHERE id=?`, sealed)
	if err := source.Close(); err != nil {
		t.Fatal(err)
	}
	before := databaseChecksum(t, path)
	interrupted, cancel := context.WithCancel(ctx)
	defer cancel()
	var foreignKeysChecked bool
	_, err = Run(interrupted, path, vault, Options{Apply: true, Progress: func(p Progress) {
		if p.Step == "target_foreign_keys" && p.State == "completed" {
			foreignKeysChecked = true
		}
		if p.Step == "target_controls" && p.State == "started" {
			cancel()
		}
	}})
	if !foreignKeysChecked || !errors.Is(err, context.Canceled) || databaseChecksum(t, path) != before {
		t.Fatal("interrupted after refunds", err)
	}
	for _, want := range []string{"converted", "current"} {
		result, err := Run(ctx, path, vault, Options{Apply: true})
		if err != nil || result.Status != want {
			t.Fatal(result, err)
		}
	}
	current, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer current.Close()
	for mode, want := range map[string]struct {
		amount  string
		updated int64
	}{"express": {"0", 88}, "voyage": {"4521001", 95}, "endless": {"1000000", 0}} {
		for _, level := range []int{8, 11, 14, 17} {
			key := fmt.Sprintf("game_bluewhale_%s_first_reward_a%d_milli", mode, level)
			var amount string
			var at int64
			err = current.DB().QueryRow(`SELECT value,updated_at FROM site_config WHERE key=?`, key).Scan(&amount, &at)
			if err != nil || amount != want.amount || at != want.updated {
				t.Fatal("advanced reward inheritance", key, amount, at, err)
			}
		}
	}
	// An A20 write exercises the widened checks on an upgraded database.
	// It must not renumber a historical result or reset the record sequence.
	mustExec(t, current.DB(), `INSERT INTO game_bluewhale_sessions(id,user_id,mode,challenge,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,ledger_rows_remaining,created_at,expires_at,terminal_at)
 VALUES('bw_EEEEEEEEEEEEEEEEEEEEEA',91,'voyage',20,42,'completed',0,0,0,0,zeroblob(16),200,86600,230)`)
	mustExec(t, current.DB(), `INSERT INTO game_bluewhale_bests(user_id,session_id,mode,lane,neg_challenge,neg_progress,overloads,loss_tenths,elapsed_centis,neg_score,build,live,previous,achieved_at)
 VALUES(91,'bw_EEEEEEEEEEEEEEEEEEEEEA','voyage',20,-20,-1,0,0,16000,-65000,'',0,-1,230)`)
	var sequence string
	err = current.DB().QueryRow(`SELECT group_concat(rank_seq || '/' || lane || '/' || neg_score, ',' ORDER BY rank_seq) FROM game_bluewhale_bests WHERE user_id=91`).Scan(&sequence)
	if err != nil || sequence != "991/9/-55000,992/20/-65000" {
		t.Fatal("retained and new voyage ranks", sequence, err)
	}
	var held string
	err = current.DB().QueryRow(`SELECT group_concat(json_extract(value,'$.domain') || '/' || json_extract(value,'$.code'), ',')
 FROM worker_checkpoints, json_each(cursor_text)
 WHERE worker_key='lifecycle_retention_v1' AND generation=9 AND attempt_count=2 AND last_success_at=100 AND next_attempt_at=180`).Scan(&held)
	if err != nil || held != "inactivity/invariant_violation,image_activity/invariant_violation,lake_notes/invariant_violation,gacha/invariant_violation,bidding/deadline_exceeded" {
		t.Fatalf("held activities and independent retry after upgrade: %q %v", held, err)
	}
	var matches bool
	err = current.DB().QueryRow(`SELECT (SELECT count(*) FROM game_bluewhale_sessions WHERE status='cancelled' AND closure_reason='rules_changed' AND sealed_snapshot IS NULL AND ledger_rows_remaining=zeroblob(16))=3
 AND EXISTS(SELECT 1 FROM game_bluewhale_sessions WHERE id=? AND general_paid_milli=30000 AND game_paid_milli=50000 AND terminal_operation_id IS NOT NULL AND status='cancelled')
 AND EXISTS(SELECT 1 FROM game_bluewhale_sessions WHERE mode='escort' AND challenge=0 AND status='cancelled' AND terminal_operation_id IS NULL)
 AND EXISTS(SELECT 1 FROM game_bluewhale_sessions WHERE challenge=4 AND status='cancelled' AND sealed_snapshot IS NULL AND closure_reason='rules_changed')
 AND EXISTS(SELECT 1 FROM game_bluewhale_sessions WHERE challenge=9 AND status='completed' AND terminal_at=125 AND closure_reason IS NULL)
 AND (SELECT count(*) FROM user_foreground_languages)=0 AND (SELECT reserved_future_rows FROM credit_capacity WHERE id=1)=zeroblob(16)`, sealed).Scan(&matches)
	if err != nil || !matches {
		t.Fatal("converted tickets and retained control rows", matches, err)
	}
	balances, err := current.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer balances.Rollback()
	for _, asset := range []ledger.Asset{ledger.General, ledger.Game} {
		wallet, err := ledger.UserAssetAccount(ctx, balances, user, asset)
		if err != nil || wallet.Balance.Big().Int64() != 50000 {
			t.Fatal(asset, wallet.Balance, err)
		}
		var total, oldTicket, refund int
		err = balances.QueryRowContext(ctx, `SELECT count(*),
 count(*) FILTER (WHERE created_at=100 AND kind='bluewhale_ticket' AND delta_sign=-1),
 count(*) FILTER (WHERE kind='bluewhale_refund' AND delta_sign=1)
 FROM credit_wallet_history WHERE account_id=?`, wallet.ID).Scan(&total, &oldTicket, &refund)
		if err != nil || total != 3 || oldTicket != 1 || refund != 1 {
			t.Fatal("indexed opening funds, old ticket and new refund", asset, total, oldTicket, refund, err)
		}
	}
}

func insertVoyageUser(t *testing.T, database *sql.DB) {
	t.Helper()
	mustExec(t, database, `INSERT INTO users(id,discord_id,username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
 VALUES(91,'tide-test','tide-test',zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),1,1)`)
}

func startPaidVoyage(t *testing.T, tx *sql.Tx, user int64, id string) {
	t.Helper()
	ctx := t.Context()
	ports, err := builtinfinance.ForModule(game.BlueWhaleID)
	if err != nil {
		t.Fatal(err)
	}
	op, err := db.GenerateOpaqueID("op_")
	if err != nil {
		t.Fatal(err)
	}
	err = ports.Solo.Start(ctx, tx, finance.SoloStart{Meta: ledger.Meta{OperationID: op, ActorUserID: user, CreatedAt: 100}, UserID: user, SessionID: id, Ticket: ledger.AmountFromMilli(80000)}, func(ctx context.Context, tx *sql.Tx, paid ledger.Payment, hold db.U128) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO game_bluewhale_sessions(id,user_id,mode,challenge,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,entry_operation_id,ledger_rows_remaining,created_at,expires_at)
  VALUES(?,?,'voyage',10,42,'playing',80000,?,?,0,?,?,100,86500)`, id, user, paid.General.Big().Int64(), paid.Game.Big().Int64(), op, db.EncodeU128(hold))
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestPaidDiveDrainsRankingBacklogAtomically(t *testing.T) {
	ctx := t.Context()
	path, vault := bootstrapTestPath(t, "paid-dive.sqlite"), bootstrapTestVault(t)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	database := store.DB()
	insertVoyageUser(t, database)
	var epoch int64
	if err = database.QueryRow("SELECT started_at FROM game_statistics_epoch WHERE id=1").Scan(&epoch); err != nil {
		t.Fatal(err)
	}
	const dive = "bw_AAAAAAAAAAAAAAAAAAAAAA"
	tx, err := database.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	fundBlueWhaleWallets(t, tx, 91)
	startPaidVoyage(t, tx, 91, dive)
	_, err = tx.ExecContext(ctx, `UPDATE game_bluewhale_sessions SET mode='endless',segment=1,status='sealed',sealed_at=110,score=900,elapsed_seconds=10,elapsed_centis=1000,
       standard_result='{"score":930,"elapsed_seconds":10,"elapsed_centis":1000,"reward":"0"}',checkpoint_hash=zeroblob(32),
       sealed_snapshot='{"version":2,"mode":"endless","phase":"pick","score":900,"ticks":600,"voyage":{"seed":42,"challenge":10,"standard":{"progress":4,"score":930,"ticks":600,"centis":1000}}}' WHERE id=?`, dive)
	if err != nil {
		t.Fatal(err)
	}
	const backlog = 513
	for i := range backlog {
		err = ranking.RecordTx(ctx, tx, ranking.Contribution{UserID: 91, Game: "fishing", Source: fmt.Sprintf("old-%d", i), SettledAt: epoch, Loss: big.NewInt(1), PositiveProfit: new(big.Int)})
		if err != nil {
			t.Fatal(err)
		}
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	at := epoch + 7*86400 + 1
	run := func(c context.Context) error {
		tx, err := database.BeginTx(c, nil)
		if err != nil {
			return err
		}
		defer tx.Rollback()
		if err = retireUnfinishedVoyages(c, tx, at); err != nil {
			return err
		}
		return tx.Commit()
	}
	interrupt, cancel := context.WithCancel(ctx)
	defer cancel()
	observed := 0
	interrupted, done := withProgress(interrupt, 64, func(p Progress) {
		if p.Phase == "bluewhale_return_ranking" && p.State == "completed" {
			observed++
			cancel()
		}
	}, time.Hour)
	err = run(interrupted)
	done()
	if !errors.Is(err, context.Canceled) || observed != 1 {
		t.Fatalf("interruption after one bounded advance: %d %v", observed, err)
	}
	var old, active int
	err = database.QueryRow(`SELECT (SELECT count(*) FROM game_rank_events WHERE game_key='fishing'),(SELECT count(*) FROM game_bluewhale_sessions WHERE id=? AND status='sealed' AND ledger_rows_remaining!=zeroblob(16))`, dive).Scan(&old, &active)
	if err != nil || old != backlog || active != 1 {
		t.Fatalf("rank or ticket partially committed: %d %d %v", old, active, err)
	}
	observed = 0
	measured, done := withProgress(ctx, 64, func(p Progress) {
		if p.Phase == "bluewhale_return_ranking" && p.State == "completed" {
			observed++
		}
	}, time.Hour)
	defer done()
	if err = run(measured); err != nil {
		t.Fatal(err)
	}
	if observed < 2 {
		t.Fatalf("expected more than one ranking advance, got %d", observed)
	}
	if err = run(measured); err != nil {
		t.Fatal(err)
	}
	var valid bool
	err = database.QueryRow(`SELECT NOT EXISTS(SELECT 1 FROM game_rank_events WHERE game_key='fishing') AND
    (SELECT count(*) FROM game_rank_events WHERE source_id=? AND settled_at=? AND loss_sign=1 AND loss_mag=nbi_u128(80000))=1 AND
    EXISTS(SELECT 1 FROM game_bluewhale_sessions WHERE id=? AND status='returned' AND closure_reason='rules_changed' AND score=900 AND elapsed_centis=1000 AND ledger_rows_remaining=zeroblob(16) AND terminal_operation_id IS NULL AND sealed_snapshot IS NULL)`, dive, at, dive).Scan(&valid)
	if err != nil || !valid {
		t.Fatalf("confirmed return, original charge or ranking: %v %v", valid, err)
	}
	t.Logf("retired paid dive at the confirmed 900/1000cs, after %d bounded ranking advances for %d expired events", observed, backlog)
}
