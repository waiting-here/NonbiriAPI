package bluewhale

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbfixture"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/replay"
	builtinfinance "github.com/waiting-here/NonbiriAPI/internal/game/builtin/finance"
	"github.com/waiting-here/NonbiriAPI/internal/game/host"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/maintenance"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
)

type testAuth struct{}

func (testAuth) AuthorizeUserMutation(ctx context.Context, tx *sql.Tx, user int64) error {
	var n int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM users WHERE id=? AND is_admin=0 AND is_banned=0`, user).Scan(&n); err != nil {
		return err
	}
	if n != 1 {
		return resources.ErrUnauthorized
	}
	return nil
}
func (testAuth) AuthorizeContinuation(context.Context, *sql.Tx, maintenance.ContinuationRequest) (maintenance.ContinuationSnapshot, error) {
	return maintenance.ContinuationSnapshot{}, maintenance.ErrContinuationDenied
}
func (testAuth) DeriveGenerationTwoSubkey(b []byte) ([]byte, error) {
	h := sha256.Sum256(b)
	return h[:], nil
}

type fixture struct {
	t    *testing.T
	s    *Service
	db   *sql.DB
	user int64
	now  atomic.Int64
	ctx  context.Context
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	f := &fixture{t: t, ctx: context.Background()}
	f.now.Store(100_000)
	path := filepath.Join(t.TempDir(), "game.db")
	dbfixture.Materialize(t, path)
	var err error
	f.db, err = sql.Open("sqlite", path+"?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	f.db.SetMaxOpenConns(1)
	t.Cleanup(func() { f.db.Close() })
	readDatabase, err := sql.Open("sqlite", path+"?mode=ro&_pragma=query_only(1)&_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	readDatabase.SetMaxOpenConns(2)
	t.Cleanup(func() { readDatabase.Close() })
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	exec := func(q string, a ...any) sql.Result {
		r, err := tx.Exec(q, a...)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	exec(`UPDATE site_config SET value='1' WHERE key IN ('games_enabled','game_bluewhale_enabled')`)
	exec(`UPDATE site_config SET value='5000' WHERE key='game_bluewhale_price_milli'`)
	exec(`UPDATE site_config SET value='1000' WHERE key IN ('game_bluewhale_express_first_reward_milli','game_bluewhale_voyage_first_reward_milli')`)
	exec(`UPDATE maintenance_state SET enabled=0 WHERE id=1`)
	zero := db.EncodeU128(db.U128{})
	r := exec(`INSERT INTO users(discord_id,username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at) VALUES('catch-test','player',?,?,?,?,?,?,?,?,100,100)`, zero, zero, zero, zero, zero, zero, zero, zero)
	f.user, err = r.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	c, err := continuity.New(f.db, testAuth{}, readDatabase)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if _, err = c.BindUserTx(f.ctx, tx, f.user); err != nil {
		t.Fatal(err)
	}
	for _, asset := range []ledger.Asset{ledger.General, ledger.Game} {
		wallet, err := ledger.CreateUserAssetAccount(f.ctx, tx, f.user, asset, 100)
		if err != nil {
			t.Fatal(err)
		}
		external, err := ledger.CodedAssetAccount(f.ctx, tx, "external", asset)
		if err != nil {
			t.Fatal(err)
		}
		op, _ := db.GenerateOpaqueID("op_")
		meta := ledger.Meta{OperationID: op, ActorUserID: f.user, CreatedAt: 100}
		var plan ledger.Plan
		if asset == ledger.Game {
			plan, err = ledger.NewAdminGameAdjustment(meta, wallet.ID, external.ID, ledger.AmountFromMilli(3000), "funding")
		} else {
			plan, err = ledger.NewAdminUserAdjustment(meta, wallet.ID, external.ID, ledger.AmountFromMilli(100000), 0, ledger.Amount{}, "funding")
		}
		if err != nil {
			t.Fatal(err)
		}
		if _, err = ledger.Apply(f.ctx, tx, plan); err != nil {
			t.Fatal(err)
		}
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	warmReaders(t, readDatabase)
	limiter, _ := game.NewStartLimiter(game.StartLimiterConfig{Now: func() time.Time { return time.UnixMilli(f.now.Load()) }})
	t.Cleanup(func() { limiter.Close() })
	ports, err := builtinfinance.ForModule(game.BlueWhaleID)
	if err != nil {
		t.Fatal(err)
	}
	f.s, err = New(Options{Shared: host.Services{Database: f.db, ReadDatabase: readDatabase, UserAuthorizer: testAuth{}, Limiter: limiter, Now: func() time.Time { return time.UnixMilli(f.now.Load()) }}, Finance: ports.Solo, BadgeReward: ports.BlueWhaleBadge, Continuation: testAuth{}})
	if err != nil {
		t.Fatal(err)
	}
	f.s.seed = func() (uint32, error) { return ^uint32(0), nil }
	t.Cleanup(func() { f.s.Close() })
	return f
}
func (f *fixture) start(mode, key string) (View, error) {
	return f.startChallenge(mode, 0, key)
}

func (f *fixture) startChallenge(mode string, challenge int, key string) (View, error) {
	price := "5"
	return f.s.Start(f.ctx, f.user, StartRequest{Mode: mode, Challenge: challenge, ExpectedPrice: &price}, key)
}

func (f *fixture) balances() (int64, int64) {
	f.t.Helper()
	tx, err := f.db.Begin()
	if err != nil {
		f.t.Fatal(err)
	}
	defer tx.Rollback()
	a, e := ledger.UserAccount(f.ctx, tx, f.user)
	if e != nil {
		f.t.Fatal(e)
	}
	b, e := ledger.UserAssetAccount(f.ctx, tx, f.user, ledger.Game)
	if e != nil {
		f.t.Fatal(e)
	}
	return a.Balance.Big().Int64(), b.Balance.Big().Int64()
}
func warmReaders(t *testing.T, database *sql.DB) {
	t.Helper()
	var readers []*sql.Conn
	defer func() {
		for _, reader := range readers {
			_ = reader.Close()
		}
	}()
	for range 2 {
		reader, err := database.Conn(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		readers = append(readers, reader)
		var users int
		if err = reader.QueryRowContext(t.Context(), "SELECT count(*) FROM users").Scan(&users); err != nil {
			t.Fatal(err)
		}
	}
}

func TestSettlementUsesVerifiedScoreAndModeFirstClear(t *testing.T) {
	f := newFixture(t)
	key := "bluewhale-game-test-start"
	who := Identity{UserID: f.user}
	first, err := f.start("express", key)
	if err != nil {
		t.Fatal(err)
	}
	if v, e := f.start("express", key); e != nil || v.ID != first.ID {
		t.Fatal(v, e)
	}
	if _, e := f.start("voyage", key); e == nil {
		t.Fatal("start key reused with another mode")
	}
	if a, b := f.balances(); a != 98000 || b != 0 {
		t.Fatal("split entry", a, b)
	}
	body := []byte(`{"width":800,"height":600,"commands":"","retired":true}`)
	if _, err = f.s.Finish(f.ctx, who, first.ID, []byte(`{"score":500000,"won":true}`)); !errors.Is(err, replay.ErrInvalid) {
		t.Fatal(err)
	}
	if _, err = f.s.Finish(f.ctx, Identity{UserID: f.user + 1}, first.ID, body); err == nil {
		t.Fatal("cross-owner finish")
	}
	started, release := make(chan struct{}), make(chan struct{})
	f.s.verifyRun = func(ctx context.Context, seed uint32, mode string, challenge int, prior, b []byte, action string) (replay.Result, error) {
		close(started)
		select {
		case <-release:
		case <-ctx.Done():
			return replay.Result{}, ctx.Err()
		}
		return replay.Result{Won: true, Score: 17}, nil
	}
	type answer struct {
		v View
		e error
	}
	answerCh := make(chan answer, 1)
	go func() { v, e := f.s.Finish(f.ctx, who, first.ID, body); answerCh <- answer{v, e} }()
	<-started
	// The verifier holds neither the SQLite writer nor a read transaction.
	if _, err = f.db.Exec("UPDATE site_config SET value='0' WHERE key='game_bluewhale_enabled'"); err != nil {
		t.Fatal(err)
	}
	if _, err = f.s.Finish(f.ctx, who, first.ID, body); !errors.Is(err, replay.ErrBusy) {
		t.Fatal(err)
	}
	close(release)
	ans := <-answerCh
	if ans.e != nil || ans.v.Status != "completed" || ans.v.Score != 17 || !ans.v.FirstClear || ans.v.Reward != "1" {
		t.Fatal(ans)
	}
	if again, e := f.s.Finish(f.ctx, who, first.ID, body); e != nil || again.Reward != ans.v.Reward {
		t.Fatal(again, e)
	}
	if a, b := f.balances(); a != 99000 || b != 0 {
		t.Fatal("general reward", a, b)
	}
	if _, e := f.start("express", key+"disabled"); !errors.Is(e, ErrDisabled) {
		t.Fatal(e)
	}
	if _, err = f.db.Exec("UPDATE site_config SET value='1' WHERE key='game_bluewhale_enabled'"); err != nil {
		t.Fatal(err)
	}
	f.s.verifyRun = func(context.Context, uint32, string, int, []byte, []byte, string) (replay.Result, error) {
		return replay.Result{Won: true, Score: 13, Ticks: 7200}, nil
	}
	for _, mode := range []string{"express", "voyage"} {
		session, e := f.start(mode, key+mode)
		if e != nil {
			t.Fatal(e)
		}
		v, e := f.s.Finish(f.ctx, who, session.ID, body)
		if e != nil || v.FirstClear != (mode == "voyage") {
			t.Fatal(v, e)
		}
	}
	for _, mode := range []string{"express", "voyage"} {
		board, e := f.s.Leaderboard(f.ctx, f.user, mode, "", "all")
		want := 17
		if mode == "voyage" {
			want = 13
		}
		if e != nil || len(board.Rows) != 1 || board.Rows[0].Score != want {
			t.Fatal(board, e)
		}
	}
}

func addTestPlayer(t *testing.T, f *fixture, discordID, username string) int64 {
	t.Helper()
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	zero := db.EncodeU128(db.U128{})
	res, err := tx.Exec(`INSERT INTO users(discord_id,username,game_profile_public,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at) VALUES(?,?,1,?,?,?,?,?,?,?,?,100,100)`,
		discordID, username, zero, zero, zero, zero, zero, zero, zero, zero)
	if err != nil {
		t.Fatal(err)
	}
	uid, err := res.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	c, err := continuity.New(f.db, testAuth{}, f.db)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if _, err = c.BindUserTx(f.ctx, tx, uid); err != nil {
		t.Fatal(err)
	}
	for _, asset := range []ledger.Asset{ledger.General, ledger.Game} {
		wallet, err := ledger.CreateUserAssetAccount(f.ctx, tx, uid, asset, 100)
		if err != nil {
			t.Fatal(err)
		}
		external, err := ledger.CodedAssetAccount(f.ctx, tx, "external", asset)
		if err != nil {
			t.Fatal(err)
		}
		op, _ := db.GenerateOpaqueID("op_")
		meta := ledger.Meta{OperationID: op, ActorUserID: uid, CreatedAt: 100}
		var plan ledger.Plan
		if asset == ledger.Game {
			plan, err = ledger.NewAdminGameAdjustment(meta, wallet.ID, external.ID, ledger.AmountFromMilli(10000), "funding")
		} else {
			plan, err = ledger.NewAdminUserAdjustment(meta, wallet.ID, external.ID, ledger.AmountFromMilli(100000), 0, ledger.Amount{}, "funding")
		}
		if err != nil {
			t.Fatal(err)
		}
		if _, err = ledger.Apply(f.ctx, tx, plan); err != nil {
			t.Fatal(err)
		}
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	return uid
}

func TestRestartRefundAndDeletion(t *testing.T) {
	f := newFixture(t)
	v, err := f.start("voyage", "bluewhale-restart-session-key")
	if err != nil {
		t.Fatal(err)
	}
	module := f.s.Module()
	for range 2 {
		if _, err = module.RecoverBeforeListen(f.ctx, 100, 10, time.Now().Add(time.Second)); err != nil {
			t.Fatal(err)
		}
	}
	current, err := f.s.Read(f.ctx, Identity{UserID: f.user})
	if err != nil || current.ID != v.ID || current.Status != "cancelled" {
		t.Fatal(current, err)
	}
	if a, b := f.balances(); a != 100000 || b != 3000 {
		t.Fatal(a, b)
	}
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	out, err := f.s.export(f.ctx, tx, f.user, 100, 10)
	if err != nil || len(out.Sessions) != 1 {
		t.Fatal(out, err)
	}
	if _, err = module.PrepareDeleteTx(f.ctx, tx, f.user, 100); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	var receipts int
	actor := startActor(f.user)
	if err = f.db.QueryRow("SELECT count(*) FROM idempotency_records WHERE scope='control_mutation' AND actor_scope_hash=?", actor[:]).Scan(&receipts); err != nil || receipts != 0 {
		t.Fatal(receipts, err)
	}
	current, err = f.s.Read(f.ctx, Identity{UserID: f.user})
	if err != nil || current != nil {
		t.Fatal(current, err)
	}
}
