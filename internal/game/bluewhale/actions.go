package bluewhale

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/config"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/replay"
	"github.com/waiting-here/NonbiriAPI/internal/game/finance"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/ledger"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
	"github.com/waiting-here/NonbiriAPI/internal/useractivity"
)

func startActor(user int64) [32]byte {
	actor, _ := idempotency.ActorScopeHash("bluewhale_user", strconv.FormatInt(user, 10))
	return actor
}

// A replacement always names the exact save that the player agreed to
// abandon. Standard and Endless use the same save slot.
type Replacement struct {
	ID      string `json:"id"`
	Segment int    `json:"segment"`
}

// These fields also form the canonical request digest. With no quote or
// replacement, it matches a pending start from before quoted tickets.
type StartRequest struct {
	Mode          string       `json:"mode"`
	Challenge     int          `json:"challenge,omitempty"`
	ExpectedPrice *string      `json:"expected_price,omitempty"`
	Replace       *Replacement `json:"replace,omitempty"`
}

func (s *Service) Start(ctx context.Context, user int64, input StartRequest, key string) (View, error) {
	mode, challenge := input.Mode, input.Challenge
	if user <= 0 || !config.ValidMode(mode) || mode == "endless" || challenge < 0 || challenge > replay.MaxChallenge || challenge != 0 && mode != "express" && mode != "voyage" {
		return View{}, ErrInvalid
	}
	if target := input.Replace; target != nil && (input.ExpectedPrice == nil || !db.ValidateOpaqueID(target.ID, "bw_") || target.Segment < 0) {
		return View{}, ErrInvalid
	}
	var expected int64
	if input.ExpectedPrice != nil {
		price, err := game.ParseAmount(*input.ExpectedPrice)
		if err != nil {
			return View{}, ErrInvalid
		}
		expected = price
	}
	if _, err := idempotency.KeyHash(key); err != nil {
		return View{}, ErrInvalid
	}
	tx, nowMS, err := s.begin(ctx)
	if err != nil {
		return View{}, err
	}
	defer tx.Rollback()
	now := nowMS / 1000
	if err = s.authorizer.AuthorizeUserMutation(ctx, tx, user); err != nil {
		return View{}, err
	}
	actor := startActor(user)
	digest, err := idempotency.RequestDigest(idempotency.DigestInput{
		ActorScopeHash: actor, Method: "POST", Route: "/api/games/bluewhale/sessions", Body: game.ConfigJSON(input),
	})
	if err != nil {
		return View{}, err
	}
	decision, err := idempotency.Begin(ctx, tx, idempotency.BeginInput{Scope: idempotency.ScopeControlMutation, ActorHash: actor, Key: key, RequestHash: digest, DecisionNow: now})
	if err != nil {
		return View{}, err
	}
	if decision.Kind == idempotency.Replay {
		var prior struct {
			ID string `json:"id"`
		}
		if json.Unmarshal(decision.ResponseBody, &prior) != nil {
			return View{}, ErrUnavailable
		}
		r, err := loadSession(ctx, tx, prior.ID, user)
		if err != nil {
			return View{}, err
		}
		return r.View, nil
	}
	// A pre-upgrade key can recover an existing receipt, never start a game.
	if input.ExpectedPrice == nil {
		return View{}, ErrRulesChanged
	}
	var maintenance bool
	if err = tx.QueryRowContext(ctx, `SELECT enabled FROM maintenance_state WHERE id=1`).Scan(&maintenance); err != nil {
		return View{}, err
	}
	if maintenance {
		return View{}, resources.ErrMaintenance
	}
	var existing string
	err = tx.QueryRowContext(ctx, `SELECT id FROM game_bluewhale_sessions WHERE user_id=? AND status='playing'`, user).Scan(&existing)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return View{}, err
	}
	if err == nil {
		r, err := loadSession(ctx, tx, existing, user)
		if err != nil {
			return View{}, err
		}
		if now < r.ExpiresAt {
			return View{}, ErrConflict
		}
		if err = finishVoyage(ctx, tx, s.finance, &r, "abandoned", now); err != nil {
			return View{}, err
		}
	}
	var sealed Replacement
	err = tx.QueryRowContext(ctx, `SELECT id,segment FROM game_bluewhale_sessions WHERE user_id=? AND status='sealed'
 AND CASE WHEN mode='endless' THEN 'voyage' ELSE mode END=?`, user, mode).Scan(&sealed.ID, &sealed.Segment)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		if input.Replace != nil {
			return View{}, ErrConflict
		}
	case err != nil:
		return View{}, err
	case input.Replace == nil || *input.Replace != sealed:
		return View{}, ErrConflict
	}
	if challenge > 0 {
		cleared, err := continuity.HasEligibilityTx(ctx, tx, user, continuity.GameOnboarding, awardScope(mode, challenge-1), "v1", now)
		if err != nil {
			return View{}, err
		}
		if !cleared {
			return View{}, ErrInvalid
		}
	}
	cfg, err := s.settings(ctx, tx)
	if err != nil {
		return View{}, err
	}
	if !cfg.Enabled {
		return View{}, ErrDisabled
	}
	if cfg.Price > expected {
		return View{}, ErrTicketPriceIncreased
	}
	reservation, _, err := s.limiter.ReserveTx(ctx, tx, user)
	if err != nil {
		return View{}, err
	}
	defer reservation.Release()
	id, err := db.GenerateOpaqueID("bw_")
	if err != nil {
		return View{}, err
	}
	op, err := db.GenerateOpaqueID("op_")
	if err != nil {
		return View{}, err
	}
	seed, err := s.seed()
	if err != nil {
		return View{}, err
	}
	if input.Replace != nil {
		// Release the old reservation in the same transaction as the new
		// ticket. If charging or creating the new voyage fails, both roll back.
		old, err := loadSession(ctx, tx, sealed.ID, user)
		if err != nil {
			return View{}, err
		}
		old.LastHash = nil
		if err = finishVoyage(ctx, tx, s.finance, &old, "abandoned", now); err != nil {
			return View{}, err
		}
	}
	reward := cfg.Reward(mode, challenge)
	var endless int64
	if mode == "voyage" {
		endless = cfg.Reward("endless", challenge)
	}
	// A nonterminal award can precede another award and a cancellation refund.
	milestoneRows := 0
	if (mode == "voyage" || mode == "bossrush") && reward > 0 {
		milestoneRows++
	}
	if endless > 0 {
		milestoneRows++
	}
	err = s.finance.Start(ctx, tx, finance.SoloStart{Meta: ledger.Meta{OperationID: op, ActorUserID: user, CreatedAt: now}, SessionID: id, UserID: user, Ticket: ledger.AmountFromMilli(cfg.Price), MayReward: reward > 0 && milestoneRows == 0, MilestoneRewards: milestoneRows}, func(ctx context.Context, tx *sql.Tx, payment ledger.Payment, hold db.U128) error {
		var receipt any
		if cfg.Price > 0 {
			receipt = op
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO game_bluewhale_sessions(id,user_id,mode,challenge,endless_reward_milli,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,entry_operation_id,ledger_rows_remaining,created_at,expires_at) VALUES(?,?,?,?,?,?,'playing',?,?,?,?,?,?,?,?)`, id, user, mode, challenge, endless, seed, cfg.Price, payment.General.Big().Int64(), payment.Game.Big().Int64(), reward, receipt, db.EncodeU128(hold), now, now+sessionSeconds)
		return err
	})
	if err != nil {
		return View{}, err
	}
	if err = useractivity.RecordActiveTx(ctx, tx, useractivity.ActiveEvent{UserID: user, At: now, Kind: useractivity.BlueWhale, Fresh: true}); err != nil {
		return View{}, err
	}
	receipt, _ := json.Marshal(struct {
		ID string `json:"id"`
	}{id})
	if err = idempotency.Complete(ctx, tx, decision, 201, receipt); err != nil {
		return View{}, err
	}
	r, err := loadSession(ctx, tx, id, user)
	if err != nil {
		return View{}, err
	}
	if err = tx.Commit(); err != nil {
		return View{}, err
	}
	reservation.Commit()

	return r.View, nil
}

func (s *Service) Read(ctx context.Context, identity Identity) (*View, error) {
	tx, nowMS, err := s.beginRead(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err = s.authorizer.AuthorizeUserMutation(ctx, tx, identity.UserID); err != nil {
		return nil, err
	}
	r, err := scanSession(tx.QueryRowContext(ctx, selectSession+` WHERE user_id=? AND status='playing'`, identity.UserID))
	if errors.Is(err, ErrNotFound) {
		r, err = scanSession(tx.QueryRowContext(ctx, selectSession+` WHERE user_id=? AND status='sealed'`, identity.UserID))
	}
	if errors.Is(err, ErrNotFound) {
		r, err = scanSession(tx.QueryRowContext(ctx, selectSession+` WHERE user_id=? AND terminal_at>? ORDER BY created_at DESC,rowid DESC LIMIT 1`, identity.UserID, nowMS/1000-retentionSeconds))
	}
	if errors.Is(err, ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if err = s.authorizeExisting(ctx, tx, r, identity, "read"); err != nil {
		return nil, err
	}
	if r.Status == "playing" && nowMS/1000 >= r.ExpiresAt {
		if err = tx.Rollback(); err != nil {
			return nil, err
		}
		v, err := s.settle(ctx, identity, r.ID, "read", nil, replay.Result{}, r.Segment)
		return &v, err
	}
	return &r.View, nil
}

func (s *Service) Resume(ctx context.Context, identity Identity, id, key string) (View, error) {
	if identity.UserID <= 0 || !db.ValidateOpaqueID(id, "bw_") {
		return View{}, ErrInvalid
	}
	if _, err := idempotency.KeyHash(key); err != nil {
		return View{}, ErrInvalid
	}
	tx, nowMS, err := s.begin(ctx)
	if err != nil {
		return View{}, err
	}
	defer tx.Rollback()
	now := nowMS / 1000
	if err = s.authorizer.AuthorizeUserMutation(ctx, tx, identity.UserID); err != nil {
		return View{}, err
	}
	r, err := loadRetainedSession(ctx, tx, id, identity.UserID, now)
	if err != nil {
		return View{}, err
	}
	if err = s.authorizeExisting(ctx, tx, r, identity, "resume"); err != nil {
		return View{}, err
	}
	if r.closedForRulesChange() {
		return receipt(ctx, tx, r)
	}
	actor := startActor(identity.UserID)
	digest, _ := idempotency.RequestDigest(idempotency.DigestInput{
		ActorScopeHash: actor,
		Method:         "POST",
		Route:          "/api/games/bluewhale/sessions/" + id + "/resume",
		Body:           []byte("{}"),
	})
	decision, err := idempotency.Begin(ctx, tx, idempotency.BeginInput{
		Scope:       idempotency.ScopeControlMutation,
		ActorHash:   actor,
		Key:         key,
		RequestHash: digest,
		DecisionNow: now,
	})
	if err != nil {
		return View{}, err
	}
	if decision.Kind == idempotency.Replay {
		return r.View, nil
	}
	if r.Status != "sealed" || identity.Segment != nil && *identity.Segment != r.Segment {
		return View{}, ErrConflict
	}
	var existing string
	err = tx.QueryRowContext(ctx, `SELECT id FROM game_bluewhale_sessions WHERE user_id=? AND status='playing'`, identity.UserID).Scan(&existing)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return View{}, err
	}
	if err == nil {
		active, err := loadSession(ctx, tx, existing, identity.UserID)
		if err != nil {
			return View{}, err
		}
		if now < active.ExpiresAt {
			return View{}, ErrConflict
		}
		active.LastHash = nil
		if err = finishVoyage(ctx, tx, s.finance, &active, "abandoned", now); err != nil {
			return View{}, err
		}
	}
	expiresAt := now + sessionSeconds
	if expiresAt <= r.CreatedAt {
		expiresAt = r.CreatedAt + 1
	}
	res, err := tx.ExecContext(ctx, `UPDATE game_bluewhale_sessions SET status='playing',sealed_at=NULL,segment=segment+1,last_request_hash=NULL,resumed_at=?,expires_at=? WHERE id=? AND user_id=? AND status='sealed'`,
		now, expiresAt, id, identity.UserID)
	if err != nil {
		return View{}, err
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		if err != nil {
			return View{}, err
		}
		return View{}, ErrConflict
	}
	if err = useractivity.RecordActiveTx(ctx, tx, useractivity.ActiveEvent{UserID: identity.UserID, At: now, Kind: useractivity.BlueWhale, Fresh: true}); err != nil {
		return View{}, err
	}
	receipt, _ := json.Marshal(struct {
		ID string `json:"id"`
	}{id})
	if err = idempotency.Complete(ctx, tx, decision, 200, receipt); err != nil {
		return View{}, err
	}
	r, err = loadSession(ctx, tx, id, identity.UserID)
	if err != nil {
		return View{}, err
	}
	if err = tx.Commit(); err != nil {
		return View{}, err
	}
	return r.View, nil
}

func (s *Service) Abandon(ctx context.Context, identity Identity, id string) (View, error) {
	if !db.ValidateOpaqueID(id, "bw_") {
		return View{}, ErrInvalid
	}
	return s.settle(ctx, identity, id, "abandon", nil, replay.Result{}, 0)
}
