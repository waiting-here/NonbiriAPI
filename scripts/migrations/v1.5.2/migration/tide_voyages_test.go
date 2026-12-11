package migration

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	builtinfinance "github.com/waiting-here/NonbiriAPI/internal/game/builtin/finance"
	"github.com/waiting-here/NonbiriAPI/internal/game/finance"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	legacyddl "github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.5.2/ddl"
)

func TestSchema63RetiresOnlyAdvancedLiveVoyagesAndRefundsOnce(t *testing.T) {
	ctx := t.Context()
	path, vault := bootstrapTestPath(t, "tide.sqlite"), bootstrapTestVault(t)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	dbtest.RestoreSchema63Fixture(t, store.DB())
	assertRetainedManifest(t, store.DB(), legacyddl.Schema63ManifestHash)
	mustExec(t, store.DB(), `INSERT INTO users(id,discord_id,username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
 VALUES(91,'tide-test','tide-test',zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),1,1)`)
	const user = 91
	const sealed = "bw_AAAAAAAAAAAAAAAAAAAAAA"
	tx, err := store.DB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	fundBlueWhaleWallets(t, tx, user)
	ports, err := builtinfinance.ForModule(game.BlueWhaleID)
	if err != nil {
		t.Fatal(err)
	}
	op, err := db.GenerateOpaqueID("op_")
	if err != nil {
		t.Fatal(err)
	}
	err = ports.Solo.Start(ctx, tx, finance.SoloStart{Meta: ledger.Meta{OperationID: op, ActorUserID: user, CreatedAt: 100}, UserID: user, SessionID: sealed, Ticket: ledger.AmountFromMilli(80000)}, func(ctx context.Context, tx *sql.Tx, paid ledger.Payment, hold db.U128) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO game_bluewhale_sessions(id,user_id,mode,challenge,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,entry_operation_id,ledger_rows_remaining,created_at,expires_at)
  VALUES(?,?,'voyage',10,42,'playing',80000,?,?,0,?,?,100,86500)`, sealed, user, paid.General.Big().Int64(), paid.Game.Big().Int64(), op, db.EncodeU128(hold))
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	mustExec(t, store.DB(), `UPDATE game_bluewhale_sessions SET mode='endless',status='sealed',sealed_snapshot='{}',sealed_at=110,segment=1,standard_result='{"score":930,"first_clear":true}' WHERE id=?`, sealed)
	mustExec(t, store.DB(), `INSERT INTO game_bluewhale_sessions(id,user_id,mode,challenge,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,ledger_rows_remaining,created_at,expires_at,sealed_snapshot,sealed_at,terminal_at)
 VALUES('bw_BBBBBBBBBBBBBBBBBBBBBQ',91,'express',5,42,'playing',0,0,0,0,zeroblob(16),100,86500,NULL,NULL,NULL),
 ('bw_CCCCCCCCCCCCCCCCCCCCCg',91,'express',4,42,'sealed',0,0,0,0,zeroblob(16),100,86500,'{}',120,NULL),
 ('bw_DDDDDDDDDDDDDDDDDDDDDw',91,'voyage',9,42,'completed',0,0,0,0,zeroblob(16),100,86500,NULL,NULL,125)`)
	if err = store.Close(); err != nil {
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
	var matches bool
	err = current.DB().QueryRow(`SELECT (SELECT count(*) FROM game_bluewhale_sessions WHERE status='cancelled' AND cancellation_reason='tide_rules_changed' AND sealed_snapshot IS NULL AND ledger_rows_remaining=zeroblob(16))=2
 AND EXISTS(SELECT 1 FROM game_bluewhale_sessions WHERE id=? AND general_paid_milli=30000 AND game_paid_milli=50000 AND terminal_operation_id IS NOT NULL AND json_extract(standard_result,'$.score')=930)
 AND EXISTS(SELECT 1 FROM game_bluewhale_sessions WHERE challenge=5 AND terminal_operation_id IS NULL)
 AND EXISTS(SELECT 1 FROM game_bluewhale_sessions WHERE challenge=4 AND status='sealed' AND sealed_at=120 AND sealed_snapshot='{}' AND cancellation_reason IS NULL)
 AND EXISTS(SELECT 1 FROM game_bluewhale_sessions WHERE challenge=9 AND status='completed' AND terminal_at=125 AND cancellation_reason IS NULL)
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
	}
}
