package bluewhale

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"path/filepath"
	"strconv"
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
	f.s, err = New(Options{Shared: host.Services{Database: f.db, ReadDatabase: readDatabase, UserAuthorizer: testAuth{}, Limiter: limiter, Now: func() time.Time { return time.UnixMilli(f.now.Load()) }}, Finance: ports.Solo, Continuation: testAuth{}})
	if err != nil {
		t.Fatal(err)
	}
	f.s.seed = func() (uint32, error) { return ^uint32(0), nil }
	t.Cleanup(func() { f.s.Close() })
	return f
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
	first, err := f.s.Start(f.ctx, f.user, "express", key)
	if err != nil {
		t.Fatal(err)
	}
	if v, e := f.s.Start(f.ctx, f.user, "express", key); e != nil || v.ID != first.ID {
		t.Fatal(v, e)
	}
	if _, e := f.s.Start(f.ctx, f.user, "voyage", key); e == nil {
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
	f.s.verify = func(ctx context.Context, seed uint32, mode string, b []byte) (replay.Result, error) {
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
	if _, e := f.s.Start(f.ctx, f.user, "express", key+"disabled"); !errors.Is(e, ErrDisabled) {
		t.Fatal(e)
	}
	if _, err = f.db.Exec("UPDATE site_config SET value='1' WHERE key='game_bluewhale_enabled'"); err != nil {
		t.Fatal(err)
	}
	f.s.verify = func(context.Context, uint32, string, []byte) (replay.Result, error) {
		return replay.Result{Won: true, Score: 13, Ticks: 7200}, nil
	}
	for _, mode := range []string{"express", "voyage"} {
		session, e := f.s.Start(f.ctx, f.user, mode, key+mode)
		if e != nil {
			t.Fatal(e)
		}
		v, e := f.s.Finish(f.ctx, who, session.ID, body)
		if e != nil || v.FirstClear != (mode == "voyage") {
			t.Fatal(v, e)
		}
	}
	for _, mode := range []string{"express", "voyage"} {
		board, e := f.s.Leaderboard(f.ctx, f.user, mode, "score", "all")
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

func TestDualLeaderboardsWindowsTiesAndLegacyExclusion(t *testing.T) {
	f := newFixture(t)
	if _, err := f.db.Exec(`UPDATE site_config SET value='0' WHERE key='game_bluewhale_price_milli'`); err != nil {
		t.Fatal(err)
	}
	body := []byte(`{"width":800,"height":600,"commands":"","retired":true}`)

	u2 := addTestPlayer(t, f, "100000000000000002", "p2")
	u3 := addTestPlayer(t, f, "100000000000000003", "p3")

	play := func(uid int64, mode, key string, atSec int64, res replay.Result) View {
		t.Helper()
		f.now.Store(atSec * 1000)
		f.s.verify = func(context.Context, uint32, string, []byte) (replay.Result, error) {
			return res, nil
		}
		s, err := f.s.Start(f.ctx, uid, mode, key)
		if err != nil {
			t.Fatal(err)
		}
		v, err := f.s.Finish(f.ctx, Identity{UserID: uid}, s.ID, body)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}

	// Old run 20 days ago (in 30d & all, outside 7d): f.user clears express in 90s with score 500.
	base := int64(5_000_000)
	vOld := play(f.user, "express", "bluewhale-old-20d-run-01", base-20*86400, replay.Result{Won: true, Score: 500, Ticks: 90 * 60})
	if vOld.ElapsedSeconds != 90 {
		t.Fatalf("expected elapsed_seconds=90, got %d", vOld.ElapsedSeconds)
	}

	// Recent runs (within 7d):
	// u2 clears in 120s score 800, then u3 ties 120s score 800 later (u2 must stay ahead on both speedrun and score!).
	play(u2, "express", "bluewhale-u2-7d-clear-01", base-2*86400, replay.Result{Won: true, Score: 800, Ticks: 120 * 60})
	play(u3, "express", "bluewhale-u3-7d-tie-0001", base-2*86400+10, replay.Result{Won: true, Score: 800, Ticks: 120 * 60})
	// f.user fails in 40s with score 1200 (counts on score board, NOT on speedrun board!).
	play(f.user, "express", "bluewhale-u1-fail-high01", base-86400, replay.Result{Won: false, Returned: false, Score: 1200, Ticks: 40 * 60})

	// Insert a migrated legacy completed session with rank_seq=0 right inside 7d window; it must be excluded.
	legacyID, _ := db.GenerateOpaqueID("bw_")
	if _, err := f.db.Exec(`INSERT INTO game_bluewhale_sessions(id,user_id,mode,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,first_clear,reward_milli,score,elapsed_seconds,rank_seq,ledger_rows_remaining,created_at,expires_at,terminal_at) VALUES(?,?,'express',1,'completed',0,0,0,0,0,0,99999,10,0,zeroblob(16),?,?,?)`,
		legacyID, u3, base-100, base+86300, base-50); err != nil {
		t.Fatal(err)
	}

	f.now.Store(base * 1000)

	// Default board="" window="" -> speedrun + 7d: only u2 and u3 completed within 7d (f.user's 90s clear was 20d ago; f.user's 7d run failed).
	defBoard, err := f.s.Leaderboard(f.ctx, f.user, "express", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if defBoard.Board != "speedrun" || defBoard.Window != "7d" || len(defBoard.Rows) != 2 {
		t.Fatalf("unexpected default speedrun 7d board: %+v", defBoard)
	}
	if defBoard.Rows[0].Identity.DisplayName != "p2" || defBoard.Rows[1].Identity.DisplayName != "p3" || defBoard.Rows[0].ElapsedSeconds != 120 {
		t.Fatalf("tie order or elapsed_seconds wrong: %+v", defBoard.Rows)
	}

	// 30d speedrun includes f.user's 90s clear at #1!
	sp30, err := f.s.Leaderboard(f.ctx, f.user, "express", "speedrun", "30d")
	if err != nil || len(sp30.Rows) != 3 || !sp30.Rows[0].IsMe || sp30.Rows[0].ElapsedSeconds != 90 {
		t.Fatalf("30d speedrun wrong: %+v, err=%v", sp30, err)
	}

	// all speedrun also has f.user #1 (90s), u2 #2 (120s), u3 #3 (120s).
	spAll, err := f.s.Leaderboard(f.ctx, f.user, "express", "speedrun", "all")
	if err != nil || len(spAll.Rows) != 3 || !spAll.Rows[0].IsMe || spAll.Rows[1].Identity.DisplayName != "p2" {
		t.Fatalf("all speedrun wrong: %+v, err=%v", spAll, err)
	}

	// 7d score includes f.user's 1200 failed run at #1, u2 (800) at #2, u3 (800) at #3.
	sc7, err := f.s.Leaderboard(f.ctx, f.user, "express", "score", "7d")
	if err != nil || len(sc7.Rows) != 3 || !sc7.Rows[0].IsMe || sc7.Rows[0].Score != 1200 || sc7.Rows[1].Identity.DisplayName != "p2" {
		t.Fatalf("7d score wrong: %+v, err=%v", sc7, err)
	}

	// Out-of-top-20 Me rank computation on both 7d and all.
	for i := range 20 {
		uid := addTestPlayer(t, f, strconv.FormatInt(int64(200000000000000100+i), 10), "top"+strconv.Itoa(i))
		play(uid, "express", "bluewhale-top-rank-key-"+strconv.Itoa(100+i), base-1000+int64(i), replay.Result{Won: true, Score: 5000 + i, Ticks: (30 + i) * 60})
	}
	f.now.Store(base * 1000)
	spAll21, err := f.s.Leaderboard(f.ctx, f.user, "express", "speedrun", "all")
	if err != nil || len(spAll21.Rows) != 20 || spAll21.Me == nil || spAll21.Me.Rank != "21" {
		t.Fatalf("expected out-of-top-20 Me.Rank=21 on all speedrun, got rows=%d me=%+v err=%v", len(spAll21.Rows), spAll21.Me, err)
	}
	sc7d21, err := f.s.Leaderboard(f.ctx, f.user, "express", "score", "7d")
	if err != nil || len(sc7d21.Rows) != 20 || sc7d21.Me == nil || sc7d21.Me.Rank != "21" {
		t.Fatalf("expected out-of-top-20 Me.Rank=21 on 7d score, got rows=%d me=%+v err=%v", len(sc7d21.Rows), sc7d21.Me, err)
	}
	if _, err := f.s.Leaderboard(f.ctx, f.user, "express", "bad", "7d"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected ErrInvalid for bad board, got %v", err)
	}
	if _, err := f.s.Leaderboard(f.ctx, f.user, "express", "score", "1y"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("expected ErrInvalid for bad window, got %v", err)
	}
}

func TestEndlessSealResumeNonBlockingStartAndDeleteCleanup(t *testing.T) {
	f := newFixture(t)
	who := Identity{UserID: f.user}
	module := f.s.Module()

	// Start an endless run (costs 5000: 3000 game + 2000 general -> general=98000, game=0).
	endlessSess, err := f.s.Start(f.ctx, f.user, "endless", "bluewhale-endless-start-01")
	if err != nil {
		t.Fatal(err)
	}
	if endlessSess.FirstReward != "0" {
		t.Fatalf("endless should have 0 first_clear_reward, got %s", endlessSess.FirstReward)
	}

	f.s.verifySeal = func(ctx context.Context, seed uint32, mode string, prior, body []byte) (replay.SealResult, error) {
		return replay.SealResult{
			Snapshot:     []byte(`{"version":1,"phase":"pick","mode":"endless"}`),
			Score:        420,
			Ticks:        3600,
			SegmentTicks: 3600,
		}, nil
	}
	f.now.Store(200_000)
	sealBody := []byte(`{"width":800,"height":600,"commands":"AgA="}`)
	sealedView, err := f.s.Seal(f.ctx, who, endlessSess.ID, sealBody)
	if err != nil {
		t.Fatalf("seal failed: %v", err)
	}
	if sealedView.Status != "sealed" || sealedView.Score != 420 || sealedView.ElapsedSeconds != 60 || sealedView.SealedAt == nil {
		t.Fatalf("unexpected sealed view: %+v", sealedView)
	}
	// Idempotent retry of exact same seal payload succeeds.
	if retryView, err := f.s.Seal(f.ctx, who, endlessSess.ID, sealBody); err != nil || retryView.Status != "sealed" {
		t.Fatalf("seal retry failed: %+v, %v", retryView, err)
	}

	// Read returns sealed session with SealedSnapshot; HomeSummaryTx includes it as active continue item.
	readSealed, err := f.s.Read(f.ctx, who)
	if err != nil || readSealed == nil || readSealed.ID != endlessSess.ID || len(readSealed.SealedSnapshot) == 0 {
		t.Fatalf("read sealed failed: %+v, %v", readSealed, err)
	}
	txCheck, _ := f.db.Begin()
	summary, err := module.HomeSummaryTx(f.ctx, txCheck, f.user)
	_ = txCheck.Rollback()
	if err != nil || len(summary.Continue) != 1 || summary.Continue[0].ResourceID != endlessSess.ID || summary.Continue[0].State != "active" {
		t.Fatalf("home summary for sealed wrong: %+v, %v", summary, err)
	}

	// RecoverBeforeListen (server restart) MUST NOT cancel sealed sessions!
	if _, err := module.RecoverBeforeListen(f.ctx, 250, 10, time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	readAfterRestart, err := f.s.Read(f.ctx, who)
	if err != nil || readAfterRestart == nil || readAfterRestart.Status != "sealed" {
		t.Fatalf("sealed session lost on restart: %+v, %v", readAfterRestart, err)
	}

	// While endless is sealed, starting an express run MUST succeed!
	expressSess, err := f.s.Start(f.ctx, f.user, "express", "bluewhale-express-while-sealed")
	if err != nil {
		t.Fatalf("start express while sealed failed: %v", err)
	}
	// Resuming endless while express is still playing (unexpired) MUST return ErrConflict.
	if _, err := f.s.Resume(f.ctx, who, endlessSess.ID, "bluewhale-resume-conflict-01"); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected ErrConflict resuming while express active, got %v", err)
	}
	// Finish express run.
	f.s.verify = func(context.Context, uint32, string, []byte) (replay.Result, error) {
		return replay.Result{Won: true, Score: 99, Ticks: 1800}, nil
	}
	if _, err := f.s.Finish(f.ctx, who, expressSess.ID, []byte(`{"width":800,"height":600,"commands":"","retired":true}`)); err != nil {
		t.Fatal(err)
	}

	// Resume endless session (free of ticket charge, carries SealedSnapshot, idempotent on same key).
	balGenBefore, balGameBefore := f.balances()
	f.now.Store(300_000)
	resumed, err := f.s.Resume(f.ctx, who, endlessSess.ID, "bluewhale-resume-ok-key-0001")
	if err != nil {
		t.Fatalf("resume failed: %v", err)
	}
	if resumed.Status != "playing" || resumed.ResumedAt == nil || resumed.SealedAt != nil || len(resumed.SealedSnapshot) == 0 {
		t.Fatalf("unexpected resumed view: %+v", resumed)
	}
	if replayResume, err := f.s.Resume(f.ctx, who, endlessSess.ID, "bluewhale-resume-ok-key-0001"); err != nil || replayResume.ID != endlessSess.ID || len(replayResume.SealedSnapshot) == 0 {
		t.Fatalf("idempotent resume replay failed: %+v, %v", replayResume, err)
	}
	if g1, g2 := f.balances(); g1 != balGenBefore || g2 != balGameBefore {
		t.Fatalf("resume charged wallet: before=(%d,%d) after=(%d,%d)", balGenBefore, balGameBefore, g1, g2)
	}

	// Seal again at pick #2, and also start a second playing session, then verify export omits sealed_snapshot and PrepareDeleteTx cancels BOTH!
	f.now.Store(400_000)
	sealBody2 := []byte(`{"width":800,"height":600,"commands":"AgE="}`)
	if _, err := f.s.Seal(f.ctx, who, endlessSess.ID, sealBody2); err != nil {
		t.Fatalf("second seal failed: %v", err)
	}
	playing2, err := f.s.Start(f.ctx, f.user, "voyage", "bluewhale-voyage-before-delete")
	if err != nil {
		t.Fatal(err)
	}
	if err := module.ValidatePersistedState(f.ctx); err != nil {
		t.Fatalf("validate persisted state failed: %v", err)
	}

	txDel, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer txDel.Rollback()
	exp, err := f.s.export(f.ctx, txDel, f.user, 400, 20)
	if err != nil {
		t.Fatalf("export failed: %v", err)
	}
	for _, sv := range exp.Sessions {
		if len(sv.SealedSnapshot) != 0 {
			t.Fatalf("export leaked sealed_snapshot on session %s", sv.ID)
		}
	}
	if len(exp.Bests) != 2 {
		t.Fatalf("expected 2 dual-board best rows for express clear, got %+v", exp.Bests)
	}
	if _, err := module.PrepareDeleteTx(f.ctx, txDel, f.user, 400); err != nil {
		t.Fatalf("PrepareDeleteTx failed with playing %s + sealed %s: %v", playing2.ID, endlessSess.ID, err)
	}
	if err := txDel.Commit(); err != nil {
		t.Fatal(err)
	}
}
func TestRestartRefundAndDeletion(t *testing.T) {
	f := newFixture(t)
	v, err := f.s.Start(f.ctx, f.user, "voyage", "bluewhale-restart-session-key")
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
