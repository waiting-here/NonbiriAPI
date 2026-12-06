// Package bluewhale settles paid voyages from verified player inputs.
package bluewhale

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"sync"
	"sync/atomic"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	blueconfig "github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/config"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/replay"
	"github.com/waiting-here/NonbiriAPI/internal/game/finance"
	"github.com/waiting-here/NonbiriAPI/internal/game/host"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/maintenance"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
)

const sessionSeconds = int64(24 * 60 * 60)
const retentionSeconds = int64(30 * 86400)

func clearScope(mode string) string { return "bluewhale:first_clear:" + mode }

var (
	ErrInvalid     = errors.New("bluewhale: invalid request")
	ErrConflict    = errors.New("bluewhale: stale checkpoint")
	ErrNotFound    = errors.New("bluewhale: session not found")
	ErrDisabled    = errors.New("bluewhale: game disabled")
	ErrUnavailable = errors.New("bluewhale: unavailable")
)

type Continuation interface {
	AuthorizeContinuation(context.Context, *sql.Tx, maintenance.ContinuationRequest) (maintenance.ContinuationSnapshot, error)
}
type Options struct {
	Shared       host.Services
	Finance      finance.Solo
	Continuation Continuation
	ReportError  func(error)
}
type Service struct {
	database      *sql.DB
	readDatabase  *sql.DB
	authorizer    resources.FinalTxAuthorizer
	finance       finance.Solo
	continuation  Continuation
	limiter       *game.StartLimiter
	now           func() time.Time
	verifying     sync.Map
	verifySlots   chan struct{}
	verify        func(context.Context, uint32, string, []byte) (replay.Result, error)
	verifySegment func(context.Context, uint32, string, []byte, []byte) (replay.Result, error)
	verifySeal    func(context.Context, uint32, string, []byte, []byte) (replay.SealResult, error)
	seed          func() (uint32, error)
	report        func(error)
	closed        atomic.Bool
	recovered     atomic.Bool
	recoveryMu    sync.Mutex
	mu            sync.Mutex
	cancel        context.CancelFunc
	done          chan struct{}
}
type Identity struct {
	UserID         int64
	SessionBinding string
}
type View struct {
	ID             string          `json:"id"`
	Mode           string          `json:"mode"`
	Seed           uint32          `json:"seed"`
	Status         string          `json:"status"`
	Score          int             `json:"score"`
	ElapsedSeconds int             `json:"elapsed_seconds"`
	Payment        game.Payment    `json:"payment"`
	FirstReward    string          `json:"first_clear_reward"`
	FirstClear     bool            `json:"first_clear"`
	Reward         string          `json:"reward"`
	CreatedAt      int64           `json:"created_at"`
	ExpiresAt      int64           `json:"expires_at"`
	SealedAt       *int64          `json:"sealed_at,omitempty"`
	ResumedAt      *int64          `json:"resumed_at,omitempty"`
	SealedSnapshot json.RawMessage `json:"sealed_snapshot,omitempty"`
	TerminalAt     *int64          `json:"terminal_at"`
}
type record struct {
	View
	User, Price, GamePaid, RewardLimit, RewardPaid, RankSeq int64
	SnapshotRaw                                             []byte
	LastHash                                                []byte
}

func New(o Options) (*Service, error) {
	if o.Shared.Database == nil || o.Shared.UserAuthorizer == nil || o.Shared.Limiter == nil || o.Finance == nil || o.Continuation == nil {
		return nil, ErrInvalid
	}
	if o.Shared.ReadDatabase == nil {
		o.Shared.ReadDatabase = o.Shared.Database
	}
	if o.Shared.Now == nil {
		o.Shared.Now = time.Now
	}
	return &Service{verifySegment: replay.VerifySegment, verifySeal: replay.VerifySeal, verifySlots: make(chan struct{}, 2), seed: randomSeed, database: o.Shared.Database, readDatabase: o.Shared.ReadDatabase, authorizer: o.Shared.UserAuthorizer, limiter: o.Shared.Limiter, finance: o.Finance, continuation: o.Continuation, now: o.Shared.Now, report: o.ReportError}, nil
}
func (s *Service) begin(ctx context.Context) (*sql.Tx, int64, error) {
	return s.beginWith(ctx, s.database, nil)
}

func (s *Service) beginRead(ctx context.Context) (*sql.Tx, int64, error) {
	return s.beginWith(ctx, s.readDatabase, &sql.TxOptions{ReadOnly: true})
}

func (s *Service) beginWith(ctx context.Context, database *sql.DB, options *sql.TxOptions) (*sql.Tx, int64, error) {
	if s.closed.Load() {
		return nil, 0, ErrUnavailable
	}
	now := s.now().UTC().UnixMilli()
	if now < 0 || now > 253402300799000-sessionSeconds*1000 {
		return nil, 0, ErrUnavailable
	}
	tx, err := database.BeginTx(ctx, options)
	return tx, now, err
}

const selectSession = `SELECT id,user_id,mode,seed,status,score,elapsed_seconds,rank_seq,price_milli,game_paid_milli,first_reward_milli,first_clear,reward_milli,created_at,expires_at,sealed_at,resumed_at,sealed_snapshot,terminal_at,last_request_hash FROM game_bluewhale_sessions`

func (s *Service) load(ctx context.Context, tx *sql.Tx, id string, user int64) (record, error) {
	return scanSession(tx.QueryRowContext(ctx, selectSession+` WHERE id=? AND user_id=?`, id, user))
}

func scanSession(row interface{ Scan(...any) error }) (record, error) {
	var r record
	var snap sql.NullString
	err := row.Scan(&r.ID, &r.User, &r.Mode, &r.Seed, &r.Status, &r.Score, &r.ElapsedSeconds, &r.RankSeq, &r.Price, &r.GamePaid, &r.RewardLimit, &r.FirstClear, &r.RewardPaid, &r.CreatedAt, &r.ExpiresAt, &r.SealedAt, &r.ResumedAt, &snap, &r.TerminalAt, &r.LastHash)
	if errors.Is(err, sql.ErrNoRows) {
		return r, ErrNotFound
	}
	if err != nil {
		return r, err
	}
	if snap.Valid && snap.String != "" {
		r.SnapshotRaw = []byte(snap.String)
		r.SealedSnapshot = json.RawMessage(snap.String)
	}
	r.Payment = game.PaymentFromMilli(r.Price, r.GamePaid)
	r.FirstReward = game.FormatAmount(r.RewardLimit)
	r.Reward = game.FormatAmount(r.RewardPaid)
	return r, err
}
func (s *Service) settings(ctx context.Context, tx *sql.Tx) (blueconfig.Settings, error) {
	rows, err := tx.QueryContext(ctx, `SELECT key,value FROM site_config WHERE key IN ('games_enabled','game_bluewhale_enabled','game_bluewhale_price_milli','game_bluewhale_express_first_reward_milli','game_bluewhale_voyage_first_reward_milli')`)
	if err != nil {
		return blueconfig.Settings{}, err
	}
	defer rows.Close()
	raw := map[string]string{}
	for rows.Next() {
		var k, v string
		if err = rows.Scan(&k, &v); err != nil {
			return blueconfig.Settings{}, err
		}
		raw[k] = v
	}
	if err = rows.Err(); err != nil {
		return blueconfig.Settings{}, err
	}
	return blueconfig.Compile(raw)
}
func (s *Service) finish(ctx context.Context, tx *sql.Tx, r *record, status string, now int64) error {
	if now < r.CreatedAt {
		now = r.CreatedAt
	}
	r.Status = status
	r.TerminalAt = &now
	r.SealedSnapshot = nil
	r.SnapshotRaw = nil
	if status == "completed" && (r.Mode == "express" || r.Mode == "voyage") {
		claimed, err := continuity.ClaimEligibilityTx(ctx, tx, r.User, continuity.GameOnboarding, clearScope(r.Mode), "v1", now, nil)
		if err != nil {
			return err
		}
		r.FirstClear = claimed
		if claimed {
			r.RewardPaid = r.RewardLimit
		}
	}
	r.Reward = game.FormatAmount(r.RewardPaid)
	id, err := db.GenerateOpaqueID("op_")
	if err != nil {
		return err
	}
	return s.finance.Finish(ctx, tx, finance.SoloFinish{Meta: ledger.Meta{OperationID: id, CreatedAt: now}, SessionID: r.ID, Reward: ledger.AmountFromMilli(r.RewardPaid), Cancelled: status == "cancelled"}, func(ctx context.Context, tx *sql.Tx, op string) error {
		r.RankSeq = 0
		if status == "completed" || status == "returned" || status == "failed" {
			if err := tx.QueryRowContext(ctx, `UPDATE game_rank_counters SET bluewhale_rank_seq=bluewhale_rank_seq+1 WHERE id=1 RETURNING bluewhale_rank_seq`).Scan(&r.RankSeq); err != nil {
				return err
			}
		}
		result, err := tx.ExecContext(ctx, `UPDATE game_bluewhale_sessions SET status=?,score=?,elapsed_seconds=?,rank_seq=?,first_clear=?,reward_milli=?,sealed_snapshot=NULL,terminal_at=?,last_request_hash=?,ledger_rows_remaining=zeroblob(16),terminal_operation_id=NULLIF(?,'') WHERE id=? AND user_id=? AND status IN ('playing','sealed')`, status, r.Score, r.ElapsedSeconds, r.RankSeq, r.FirstClear, r.RewardPaid, now, r.LastHash, op, r.ID, r.User)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if n != 1 {
			return ErrConflict
		}
		if status == "completed" || status == "returned" || status == "failed" {
			_, err = tx.ExecContext(ctx, `INSERT INTO game_bluewhale_bests(user_id,mode,board,score,elapsed_seconds,achieved_at,rank_seq) VALUES(?,?,'score',?,?,?,?) ON CONFLICT(user_id,mode,board) DO UPDATE SET score=excluded.score,elapsed_seconds=excluded.elapsed_seconds,achieved_at=excluded.achieved_at,rank_seq=excluded.rank_seq WHERE excluded.score>game_bluewhale_bests.score`, r.User, r.Mode, r.Score, r.ElapsedSeconds, now, r.RankSeq)
			if err != nil {
				return err
			}
		}
		if status == "completed" {
			_, err = tx.ExecContext(ctx, `INSERT INTO game_bluewhale_bests(user_id,mode,board,score,elapsed_seconds,achieved_at,rank_seq) VALUES(?,?,'speedrun',?,?,?,?) ON CONFLICT(user_id,mode,board) DO UPDATE SET score=excluded.score,elapsed_seconds=excluded.elapsed_seconds,achieved_at=excluded.achieved_at,rank_seq=excluded.rank_seq WHERE excluded.elapsed_seconds<game_bluewhale_bests.elapsed_seconds OR (excluded.elapsed_seconds=game_bluewhale_bests.elapsed_seconds AND excluded.score>game_bluewhale_bests.score)`, r.User, r.Mode, r.Score, r.ElapsedSeconds, now, r.RankSeq)
		}
		return err
	})
}
func randomSeed() (uint32, error) {
	var b [4]byte
	_, err := rand.Read(b[:])
	return binary.LittleEndian.Uint32(b[:]), err
}
