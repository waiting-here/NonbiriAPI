// Package bluewhale settles paid voyages from verified player inputs.
package bluewhale

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"time"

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
	ErrInvalid              = errors.New("bluewhale: invalid request")
	ErrConflict             = errors.New("bluewhale: stale checkpoint")
	ErrRulesChanged         = errors.New("bluewhale: refresh to use current game rules")
	ErrTicketPriceIncreased = errors.New("bluewhale: ticket price increased")
	ErrNotFound             = errors.New("bluewhale: session not found")
	ErrDisabled             = errors.New("bluewhale: game disabled")
	ErrUnavailable          = errors.New("bluewhale: unavailable")
)

type Continuation interface {
	AuthorizeContinuation(context.Context, *sql.Tx, maintenance.ContinuationRequest) (maintenance.ContinuationSnapshot, error)
}
type Options struct {
	Shared       host.Services
	Finance      finance.Solo
	BadgeReward  finance.BlueWhaleBadge
	Continuation Continuation
	ReportError  func(error)
}
type Service struct {
	database     *sql.DB
	readDatabase *sql.DB
	authorizer   resources.FinalTxAuthorizer
	finance      finance.Solo
	badgeReward  finance.BlueWhaleBadge
	continuation Continuation
	limiter      *game.StartLimiter
	now          func() time.Time
	verifying    sync.Map
	verifySlots  chan struct{}

	verifyRun  func(context.Context, uint32, string, int, []byte, []byte, string) (replay.Result, error)
	seed       func() (uint32, error)
	report     func(error)
	closed     atomic.Bool
	recovered  atomic.Bool
	recoveryMu sync.Mutex
	mu         sync.Mutex
	cancel     context.CancelFunc
	done       chan struct{}
}
type Identity struct {
	UserID         int64
	SessionBinding string
	Segment        *int
}
type StandardResult struct {
	FirstClear     bool   `json:"first_clear"`
	Reward         string `json:"reward"`
	Score          int    `json:"score"`
	ElapsedSeconds int    `json:"elapsed_seconds"`
	ElapsedCentis  int    `json:"elapsed_centis"`
	PersonalBest   bool   `json:"personal_best"`
}
type View struct {
	Progress  *blueconfig.Progress `json:"progress,omitempty"`
	Challenge int                  `json:"challenge"`

	Segment        int             `json:"segment"`
	ElapsedCentis  int             `json:"elapsed_centis"`
	EndlessReward  string          `json:"endless_first_clear_reward"`
	Standard       *StandardResult `json:"standard,omitempty"`
	Mark           *RankMark       `json:"mark,omitempty"`
	PersonalBest   bool            `json:"personal_best"`
	ID             string          `json:"id"`
	Mode           string          `json:"mode"`
	Seed           uint32          `json:"seed"`
	ClosureReason  string          `json:"closure_reason,omitempty"`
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
	User, Price, GamePaid, RewardLimit, RewardPaid, EndlessLimit, newReward int64
	CheckpointHash, Hold                                                    []byte
	SnapshotRaw                                                             []byte
	LastHash                                                                []byte
}

func New(o Options) (*Service, error) {
	if o.Shared.Database == nil || o.Shared.UserAuthorizer == nil || o.Shared.Limiter == nil || o.Finance == nil || o.BadgeReward == nil || o.Continuation == nil {
		return nil, ErrInvalid
	}
	if o.Shared.ReadDatabase == nil {
		o.Shared.ReadDatabase = o.Shared.Database
	}
	if o.Shared.Now == nil {
		o.Shared.Now = time.Now
	}
	return &Service{verifyRun: replay.VerifyRun, verifySlots: make(chan struct{}, 2), seed: randomSeed, database: o.Shared.Database, readDatabase: o.Shared.ReadDatabase, authorizer: o.Shared.UserAuthorizer, limiter: o.Shared.Limiter, finance: o.Finance, badgeReward: o.BadgeReward, continuation: o.Continuation, now: o.Shared.Now, report: o.ReportError}, nil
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

const selectSession = `SELECT id,user_id,mode,seed,status,score,elapsed_seconds,challenge,segment,elapsed_centis,endless_reward_milli,standard_result,rank_mark,personal_best,checkpoint_hash,ledger_rows_remaining,price_milli,game_paid_milli,first_reward_milli,first_clear,reward_milli,created_at,expires_at,sealed_at,resumed_at,sealed_snapshot,terminal_at,last_request_hash,COALESCE(closure_reason,'') FROM game_bluewhale_sessions`

func loadSession(ctx context.Context, tx *sql.Tx, id string, user int64) (record, error) {
	return scanSession(tx.QueryRowContext(ctx, selectSession+` WHERE id=? AND user_id=?`, id, user))
}

// Player submissions can name a closed voyage directly, including a retry
// from an old tab. Limit them to the same window as the player's history.
func loadRetainedSession(ctx context.Context, tx *sql.Tx, id string, user, now int64) (record, error) {
	return scanSession(tx.QueryRowContext(ctx, selectSession+` WHERE id=? AND user_id=? AND (terminal_at IS NULL OR terminal_at>?)`, id, user, now-retentionSeconds))
}

func scanSession(row interface{ Scan(...any) error }) (record, error) {
	var r record
	var snap, standard, mark sql.NullString
	err := row.Scan(&r.ID, &r.User, &r.Mode, &r.Seed, &r.Status, &r.Score, &r.ElapsedSeconds, &r.Challenge, &r.Segment, &r.ElapsedCentis, &r.EndlessLimit, &standard, &mark, &r.PersonalBest, &r.CheckpointHash, &r.Hold, &r.Price, &r.GamePaid, &r.RewardLimit, &r.FirstClear, &r.RewardPaid, &r.CreatedAt, &r.ExpiresAt, &r.SealedAt, &r.ResumedAt, &snap, &r.TerminalAt, &r.LastHash, &r.ClosureReason)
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
	if standard.Valid && json.Unmarshal([]byte(standard.String), &r.Standard) != nil || mark.Valid && json.Unmarshal([]byte(mark.String), &r.Mark) != nil {
		return record{}, host.ErrInvariant
	}
	r.EndlessReward = game.FormatAmount(r.EndlessLimit)
	r.Payment = game.PaymentFromMilli(r.Price, r.GamePaid)
	r.FirstReward = game.FormatAmount(r.RewardLimit)
	r.Reward = game.FormatAmount(r.RewardPaid)
	return r, err
}
func (s *Service) settings(ctx context.Context, tx *sql.Tx) (blueconfig.Settings, error) {
	keys := (blueconfig.Codec{}).Keys()
	args := []any{game.GamesEnabledKey}
	for _, key := range keys {
		args = append(args, key)
	}
	rows, err := tx.QueryContext(ctx, `SELECT key,value FROM site_config WHERE key IN (?`+strings.Repeat(",?", len(keys))+`)`, args...)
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

func finishVoyage(ctx context.Context, tx *sql.Tx, wallets finance.Solo, r *record, status string, now int64) error {
	now = max(now, r.CreatedAt)
	if r.Mark != nil && (r.Mode == "endless" || r.Mode == "bossrush") {
		r.Mark.Live = false
		if err := closeRanks(ctx, tx, r.User, r.ID); err != nil {
			return err
		}
	}
	r.Status = status
	r.TerminalAt = &now
	r.SealedSnapshot = nil
	r.SnapshotRaw = nil
	op, err := db.GenerateOpaqueID("op_")
	if err != nil {
		return err
	}
	return wallets.Finish(ctx, tx, finance.SoloFinish{Meta: ledger.Meta{OperationID: op, CreatedAt: now}, SessionID: r.ID, Reward: ledger.AmountFromMilli(r.newReward), Cancelled: status == "cancelled"}, func(ctx context.Context, tx *sql.Tx, op string) error {
		res, err := tx.ExecContext(ctx, `UPDATE game_bluewhale_sessions SET status=?,closure_reason=NULLIF(?,''),score=?,elapsed_seconds=?,elapsed_centis=?,rank_mark=?,personal_best=?,first_clear=?,reward_milli=?,sealed_snapshot=NULL,terminal_at=?,last_request_hash=?,ledger_rows_remaining=zeroblob(16),terminal_operation_id=NULLIF(?,'') WHERE id=? AND user_id=? AND status IN ('playing','sealed')`, status, r.ClosureReason, r.Score, r.ElapsedSeconds, r.ElapsedCentis, markJSON(r.Mark), r.PersonalBest, r.FirstClear, r.RewardPaid, now, r.LastHash, op, r.ID, r.User)
		return changed(res, err)
	})
}
func changed(result sql.Result, err error) error {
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
	return nil
}
func randomSeed() (uint32, error) {
	var b [4]byte
	_, err := rand.Read(b[:])
	return binary.LittleEndian.Uint32(b[:]), err
}
