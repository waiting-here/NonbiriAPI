package bluewhale

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"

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

func (s *Service) Start(ctx context.Context, user int64, mode, key string) (View, error) {
	if user <= 0 || !config.ValidMode(mode) {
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
	if err = s.authorizer.AuthorizeUserMutation(ctx, tx, user); err != nil {
		return View{}, err
	}
	actor := startActor(user)
	digest, _ := idempotency.RequestDigest(idempotency.DigestInput{ActorScopeHash: actor, Method: "POST", Route: "/api/games/bluewhale/sessions", Body: game.ConfigJSON(struct {
		Mode string `json:"mode"`
	}{mode})})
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
		r, err := s.load(ctx, tx, prior.ID, user)
		if err != nil {
			return View{}, err
		}

		return r.View, nil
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
		r, err := s.load(ctx, tx, existing, user)
		if err != nil {
			return View{}, err
		}
		if now < r.ExpiresAt {
			return View{}, ErrConflict
		}
		if err = s.finish(ctx, tx, &r, "abandoned", now); err != nil {
			return View{}, err
		}
	}
	cfg, err := s.settings(ctx, tx)
	if err != nil {
		return View{}, err
	}
	if !cfg.Enabled {
		return View{}, ErrDisabled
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
	var reward int64
	switch mode {
	case "express":
		reward = cfg.Express
	case "voyage":
		reward = cfg.Voyage
	}
	err = s.finance.Start(ctx, tx, finance.SoloStart{Meta: ledger.Meta{OperationID: op, ActorUserID: user, CreatedAt: now}, SessionID: id, UserID: user, Ticket: ledger.AmountFromMilli(cfg.Price), MayReward: reward > 0}, func(ctx context.Context, tx *sql.Tx, payment ledger.Payment, hold db.U128) error {
		var receipt any
		if cfg.Price > 0 {
			receipt = op
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO game_bluewhale_sessions(id,user_id,mode,seed,status,price_milli,general_paid_milli,game_paid_milli,first_reward_milli,entry_operation_id,ledger_rows_remaining,created_at,expires_at) VALUES(?,?,?,?,'playing',?,?,?,?,?,?,?,?)`, id, user, mode, seed, cfg.Price, payment.General.Big().Int64(), payment.Game.Big().Int64(), reward, receipt, db.EncodeU128(hold), now, now+sessionSeconds)
		return err
	})
	if err != nil {
		return View{}, err
	}
	if err = useractivity.RecordActiveTx(ctx, tx, useractivity.ActiveEvent{UserID: user, At: now, Kind: "game", Fresh: true}); err != nil {
		return View{}, err
	}
	receipt, _ := json.Marshal(struct {
		ID string `json:"id"`
	}{id})
	if err = idempotency.Complete(ctx, tx, decision, 201, receipt); err != nil {
		return View{}, err
	}
	r, err := s.load(ctx, tx, id, user)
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
		v, err := s.settle(ctx, identity, r.ID, "read", nil, replay.Result{})
		return &v, err
	}
	return &r.View, nil
}

// Verify inputs outside both database pools. Recheck the owner, maintenance
// gate, expiry and terminal receipt in the write transaction before posting.
func (s *Service) Finish(ctx context.Context, identity Identity, id string, body []byte) (View, error) {
	if !db.ValidateOpaqueID(id, "bw_") || len(body) == 0 || len(body) > replay.MaxBodyBytes {
		return View{}, ErrInvalid
	}
	sum := sha256.Sum256(body)
	tx, nowMS, err := s.beginRead(ctx)
	if err != nil {
		return View{}, err
	}
	defer tx.Rollback()
	if err = s.authorizer.AuthorizeUserMutation(ctx, tx, identity.UserID); err != nil {
		return View{}, err
	}
	r, err := s.load(ctx, tx, id, identity.UserID)
	if err != nil {
		return View{}, err
	}
	if err = s.authorizeExisting(ctx, tx, r, identity, "finish"); err != nil {
		return View{}, err
	}
	if r.TerminalAt != nil {
		if bytes.Equal(r.LastHash, sum[:]) {
			return r.View, nil
		}
		return View{}, ErrConflict
	}
	if r.Status != "playing" {
		return View{}, ErrConflict
	}
	if err = tx.Rollback(); err != nil {
		return View{}, err
	}
	var result replay.Result
	if nowMS/1000 < r.ExpiresAt {
		if _, loaded := s.verifying.LoadOrStore(r.User, true); loaded {
			return View{}, replay.ErrBusy
		}
		defer s.verifying.Delete(r.User)
		select {
		case s.verifySlots <- struct{}{}:
			defer func() { <-s.verifySlots }()
		default:
			return View{}, replay.ErrBusy
		}
		ticks, err := replay.TickCount(body)
		if err != nil {
			return View{}, err
		}
		segmentStart := r.CreatedAt
		if r.ResumedAt != nil {
			segmentStart = *r.ResumedAt
		}
		if int64(ticks) > (nowMS/1000-segmentStart+2)*60 {
			return View{}, ErrInvalid
		}
		if len(r.SnapshotRaw) == 0 && s.verify != nil {
			result, err = s.verify(ctx, r.Seed, r.Mode, body)
		} else {
			result, err = s.verifySegment(ctx, r.Seed, r.Mode, r.SnapshotRaw, body)
		}
		if err != nil {
			return View{}, err
		}
	}
	return s.settle(ctx, identity, id, "finish", sum[:], result)
}

func (s *Service) Seal(ctx context.Context, identity Identity, id string, body []byte) (View, error) {
	if !db.ValidateOpaqueID(id, "bw_") || len(body) == 0 || len(body) > replay.MaxBodyBytes {
		return View{}, ErrInvalid
	}
	sum := sha256.Sum256(body)
	readTx, nowMS, err := s.beginRead(ctx)
	if err != nil {
		return View{}, err
	}
	defer readTx.Rollback()
	if err = s.authorizer.AuthorizeUserMutation(ctx, readTx, identity.UserID); err != nil {
		return View{}, err
	}
	r, err := s.load(ctx, readTx, id, identity.UserID)
	if err != nil {
		return View{}, err
	}
	if err = s.authorizeExisting(ctx, readTx, r, identity, "seal"); err != nil {
		return View{}, err
	}
	if r.Status == "sealed" && bytes.Equal(r.LastHash, sum[:]) {
		return r.View, nil
	}
	if r.Mode != "endless" {
		return View{}, ErrInvalid
	}
	if r.Status != "playing" {
		return View{}, ErrConflict
	}
	var otherSealed string
	err = readTx.QueryRowContext(ctx, `SELECT id FROM game_bluewhale_sessions WHERE user_id=? AND status='sealed'`, identity.UserID).Scan(&otherSealed)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return View{}, err
	}
	if err == nil && otherSealed != id {
		return View{}, ErrConflict
	}
	if err = readTx.Rollback(); err != nil {
		return View{}, err
	}
	if nowMS/1000 >= r.ExpiresAt {
		_, err := s.settle(ctx, identity, id, "read", nil, replay.Result{})
		if err != nil {
			return View{}, err
		}
		return View{}, ErrConflict
	}
	if _, loaded := s.verifying.LoadOrStore(r.User, true); loaded {
		return View{}, replay.ErrBusy
	}
	defer s.verifying.Delete(r.User)
	select {
	case s.verifySlots <- struct{}{}:
		defer func() { <-s.verifySlots }()
	default:
		return View{}, replay.ErrBusy
	}
	ticks, err := replay.TickCount(body)
	if err != nil {
		return View{}, err
	}
	segmentStart := r.CreatedAt
	if r.ResumedAt != nil {
		segmentStart = *r.ResumedAt
	}
	if int64(ticks) > (nowMS/1000-segmentStart+2)*60 {
		return View{}, ErrInvalid
	}
	sealRes, err := s.verifySeal(ctx, r.Seed, r.Mode, r.SnapshotRaw, body)
	if err != nil {
		return View{}, err
	}
	tx, writeNowMS, err := s.begin(ctx)
	if err != nil {
		return View{}, err
	}
	defer tx.Rollback()
	if err = s.authorizer.AuthorizeUserMutation(ctx, tx, identity.UserID); err != nil {
		return View{}, err
	}
	r, err = s.load(ctx, tx, id, identity.UserID)
	if err != nil {
		return View{}, err
	}
	if err = s.authorizeExisting(ctx, tx, r, identity, "seal"); err != nil {
		return View{}, err
	}
	if r.Status == "sealed" && bytes.Equal(r.LastHash, sum[:]) {
		return r.View, nil
	}
	if r.Mode != "endless" {
		return View{}, ErrInvalid
	}
	if r.Status != "playing" {
		return View{}, ErrConflict
	}
	now := writeNowMS / 1000
	if now >= r.ExpiresAt {
		r.LastHash = nil
		if err = s.finish(ctx, tx, &r, "abandoned", now); err != nil {
			return View{}, err
		}
		if err = tx.Commit(); err != nil {
			return View{}, err
		}
		return View{}, ErrConflict
	}
	err = tx.QueryRowContext(ctx, `SELECT id FROM game_bluewhale_sessions WHERE user_id=? AND status='sealed'`, identity.UserID).Scan(&otherSealed)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return View{}, err
	}
	if err == nil {
		return View{}, ErrConflict
	}
	sealedAt := now
	if sealedAt < r.CreatedAt {
		sealedAt = r.CreatedAt
	}
	res, err := tx.ExecContext(ctx, `UPDATE game_bluewhale_sessions SET status='sealed',score=?,elapsed_seconds=?,sealed_snapshot=?,sealed_at=?,last_request_hash=? WHERE id=? AND user_id=? AND status='playing'`,
		sealRes.Score, sealRes.Ticks/60, string(sealRes.Snapshot), sealedAt, sum[:], id, identity.UserID)
	if err != nil {
		return View{}, err
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		if err != nil {
			return View{}, err
		}
		return View{}, ErrConflict
	}
	r, err = s.load(ctx, tx, id, identity.UserID)
	if err != nil {
		return View{}, err
	}
	if err = tx.Commit(); err != nil {
		return View{}, err
	}
	return r.View, nil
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
	r, err := s.load(ctx, tx, id, identity.UserID)
	if err != nil {
		return View{}, err
	}
	if err = s.authorizeExisting(ctx, tx, r, identity, "resume"); err != nil {
		return View{}, err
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
	if r.Status != "sealed" {
		return View{}, ErrConflict
	}
	var existing string
	err = tx.QueryRowContext(ctx, `SELECT id FROM game_bluewhale_sessions WHERE user_id=? AND status='playing'`, identity.UserID).Scan(&existing)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return View{}, err
	}
	if err == nil {
		active, err := s.load(ctx, tx, existing, identity.UserID)
		if err != nil {
			return View{}, err
		}
		if now < active.ExpiresAt {
			return View{}, ErrConflict
		}
		active.LastHash = nil
		if err = s.finish(ctx, tx, &active, "abandoned", now); err != nil {
			return View{}, err
		}
	}
	expiresAt := now + sessionSeconds
	if expiresAt <= r.CreatedAt {
		expiresAt = r.CreatedAt + 1
	}
	res, err := tx.ExecContext(ctx, `UPDATE game_bluewhale_sessions SET status='playing',sealed_at=NULL,resumed_at=?,expires_at=? WHERE id=? AND user_id=? AND status='sealed'`,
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
	if err = useractivity.RecordActiveTx(ctx, tx, useractivity.ActiveEvent{UserID: identity.UserID, At: now, Kind: "game", Fresh: true}); err != nil {
		return View{}, err
	}
	receipt, _ := json.Marshal(struct {
		ID string `json:"id"`
	}{id})
	if err = idempotency.Complete(ctx, tx, decision, 200, receipt); err != nil {
		return View{}, err
	}
	r, err = s.load(ctx, tx, id, identity.UserID)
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
	return s.settle(ctx, identity, id, "abandon", nil, replay.Result{})
}

func (s *Service) settle(ctx context.Context, identity Identity, id, action string, digest []byte, result replay.Result) (View, error) {
	tx, nowMS, err := s.begin(ctx)
	if err != nil {
		return View{}, err
	}
	defer tx.Rollback()
	if err = s.authorizer.AuthorizeUserMutation(ctx, tx, identity.UserID); err != nil {
		return View{}, err
	}
	r, err := s.load(ctx, tx, id, identity.UserID)
	if err != nil {
		return View{}, err
	}
	if err = s.authorizeExisting(ctx, tx, r, identity, action); err != nil {
		return View{}, err
	}
	if r.TerminalAt != nil {
		if action == "read" || action == "abandon" && r.Status == "abandoned" || action == "finish" && bytes.Equal(r.LastHash, digest) {
			return r.View, nil
		}
		return View{}, ErrConflict
	}
	if action == "finish" && r.Status != "playing" {
		return View{}, ErrConflict
	}
	now := nowMS / 1000
	status := "abandoned"
	if action == "read" && (r.Status == "sealed" || now < r.ExpiresAt) {
		return r.View, nil
	}
	if action == "finish" && now < r.ExpiresAt {
		r.Score = result.Score
		r.ElapsedSeconds = result.Ticks / 60
		status = "failed"
		if result.Won {
			status = "completed"
		} else if result.Returned {
			status = "returned"
		}
	}
	r.LastHash = digest
	if err = s.finish(ctx, tx, &r, status, now); err != nil {
		return View{}, err
	}
	return r.View, tx.Commit()
}
