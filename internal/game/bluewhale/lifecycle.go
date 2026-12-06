package bluewhale

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	blueconfig "github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/config"
	"github.com/waiting-here/NonbiriAPI/internal/game/host"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/maintenance"
)

type Best struct {
	Mode           string `json:"mode"`
	Board          string `json:"board"`
	Score          int    `json:"score"`
	ElapsedSeconds int    `json:"elapsed_seconds"`
	AchievedAt     int64  `json:"achieved_at"`
	RankSeq        int64  `json:"rank_seq"`
}
type Export struct {
	Sessions            []View `json:"sessions"`
	Bests               []Best `json:"bests"`
	ExpressFirstCleared bool   `json:"express_first_cleared"`
	VoyageFirstCleared  bool   `json:"voyage_first_cleared"`
}

func (s *Service) Module() *host.Module {
	available := func(mode, spec string) bool { return !s.closed.Load() && blueconfig.ValidMode(mode) && spec == "" }
	return &host.Module{
		ValidatePersistedState: s.validate,
		RecoverBeforeListen: func(ctx context.Context, now int64, limit int, deadline time.Time) (host.WorkResult, error) {
			s.recoveryMu.Lock()
			defer s.recoveryMu.Unlock()
			r, err := s.work(ctx, now, limit, deadline, !s.recovered.Load())
			if err == nil && !r.More {
				s.recovered.Store(true)
			}
			return r, err
		},
		RegisterRoutes: func(r host.Registrars) error {
			if err := s.registerRoutes(r); err != nil {
				return err
			}
			return r.Maintenance.Register("bluewhale_session", s.registration())
		},
		StartWorker: s.startWorker, Close: s.Close, Available: available, ReadyTx: func(context.Context, *sql.Tx) bool { return !s.closed.Load() && s.recovered.Load() },
		UserSnapshotTx: func(ctx context.Context, tx *sql.Tx, user, now int64, value game.ConfigValue) (game.UserSnapshot, error) {
			var out blueconfig.Snapshot
			if err := json.Unmarshal(value.UserWire(available), &out.Wire); err != nil {
				return game.UserSnapshot{}, err
			}
			out.Available = available("express", "")
			var err error
			out.ExpressFirstCleared, out.VoyageFirstCleared, err = s.clearances(ctx, tx, user, now)
			if err != nil {
				return game.UserSnapshot{}, err
			}
			return game.UserSnapshot{Config: game.ConfigJSON(out)}, nil
		},
		HomeSummaryTx: func(ctx context.Context, tx *sql.Tx, user int64) (game.HomeSummary, error) {
			out := game.HomeSummary{Continue: []game.ContinueItem{}, PendingResults: []game.PendingResult{}}
			var id string
			err := tx.QueryRowContext(ctx, `SELECT id FROM game_bluewhale_sessions WHERE user_id=? AND status IN ('playing','sealed') ORDER BY CASE WHEN status='playing' THEN 0 ELSE 1 END LIMIT 1`, user).Scan(&id)
			if errors.Is(err, sql.ErrNoRows) {
				return out, nil
			}
			if err == nil {
				out.Continue = append(out.Continue, game.ContinueItem{Game: game.BlueWhaleID, ResourceID: id, State: "active", RouteID: "game-bluewhale"})
			}
			return out, err
		},
		ActiveCountsTx: func(ctx context.Context, tx *sql.Tx) (game.ActiveCounts, error) {
			out := game.ActiveCounts{Games: []game.GameCount{}, Queues: []game.QueueCount{}}
			rows, err := tx.QueryContext(ctx, `SELECT mode,count(*) FROM game_bluewhale_sessions WHERE status='playing' GROUP BY mode ORDER BY mode`)
			if err != nil {
				return out, err
			}
			defer rows.Close()
			for rows.Next() {
				var mode string
				var n int64
				if err = rows.Scan(&mode, &n); err != nil {
					return out, err
				}
				out.Games = append(out.Games, game.GameCount{Game: game.BlueWhaleID, Mode: &mode, Count: strconv.FormatInt(n, 10)})
			}
			return out, rows.Err()
		},
		ExportTx: func(ctx context.Context, tx *sql.Tx, user, now int64, limit int) (any, host.Finalizer, error) {
			v, err := s.export(ctx, tx, user, now, limit)
			return v, nil, err
		},
		PrepareDeleteTx: func(ctx context.Context, tx *sql.Tx, user, now int64) (host.Finalizer, error) {
			return nil, s.deleteUser(ctx, tx, user, now)
		},
		Retain: s.retain,
	}
}
func (s *Service) clearances(ctx context.Context, tx *sql.Tx, user, now int64) (bool, bool, error) {
	express, err := continuity.HasEligibilityTx(ctx, tx, user, continuity.GameOnboarding, clearScope("express"), "v1", now)
	if err != nil {
		return false, false, err
	}
	voyage, err := continuity.HasEligibilityTx(ctx, tx, user, continuity.GameOnboarding, clearScope("voyage"), "v1", now)
	return express, voyage, err
}
func (s *Service) work(ctx context.Context, now int64, limit int, deadline time.Time, restart bool) (host.WorkResult, error) {
	out := host.WorkResult{}
	predicate := "status='playing' AND expires_at<=?"
	cutoff := now
	if restart {
		cutoff = 253402300799
	}
	var pending bool
	if err := s.readDatabase.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM game_bluewhale_sessions WHERE `+predicate+`)`, cutoff).Scan(&pending); err != nil || !pending {
		return out, err
	}
	for out.Processed < limit && time.Now().Before(deadline) {
		tx, err := s.database.BeginTx(ctx, nil)
		if err != nil {
			return out, err
		}
		var id string
		var user int64
		err = tx.QueryRowContext(ctx, `SELECT id,user_id FROM game_bluewhale_sessions WHERE `+predicate+` ORDER BY expires_at,id LIMIT 1`, cutoff).Scan(&id, &user)
		if errors.Is(err, sql.ErrNoRows) {
			tx.Rollback()
			return out, nil
		}
		if err == nil {
			var r record
			r, err = s.load(ctx, tx, id, user)
			if err == nil {
				r.LastHash = nil
				status := "abandoned"
				if restart {
					status = "cancelled"
				}
				err = s.finish(ctx, tx, &r, status, now)
			}
		}
		if err == nil {
			err = tx.Commit()
		} else {
			tx.Rollback()
		}
		if err != nil {
			return out, err
		}
		out.Processed++
	}
	err := s.readDatabase.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM game_bluewhale_sessions WHERE `+predicate+`)`, cutoff).Scan(&out.More)
	return out, err
}
func (s *Service) startWorker(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed.Load() || s.cancel != nil {
		return ErrUnavailable
	}
	ctx, s.cancel = context.WithCancel(ctx)
	s.done = make(chan struct{})
	go func() {
		defer close(s.done)
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				_, err := s.work(ctx, s.now().Unix(), 100, time.Now().Add(time.Second), false)
				if err != nil && ctx.Err() == nil && s.report != nil {
					s.report(err)
				}
			}
		}
	}()
	return nil
}
func (s *Service) Close() error {
	if !s.closed.CompareAndSwap(false, true) {
		return nil
	}
	s.mu.Lock()
	cancel, done := s.cancel, s.done
	s.mu.Unlock()
	if cancel != nil {
		cancel()
		<-done
	}
	return nil
}
func (s *Service) export(ctx context.Context, tx *sql.Tx, user, now int64, limit int) (Export, error) {
	out := Export{Sessions: []View{}, Bests: []Best{}}
	var err error
	out.ExpressFirstCleared, out.VoyageFirstCleared, err = s.clearances(ctx, tx, user, now)
	if err != nil {
		return out, err
	}
	rows, err := tx.QueryContext(ctx, selectSession+` WHERE user_id=? AND (terminal_at IS NULL OR terminal_at>?) ORDER BY created_at,id LIMIT ?`, user, now-retentionSeconds, limit+1)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		if len(out.Sessions) == limit {
			return out, host.ErrResourceLimit
		}
		r, err := scanSession(rows)
		if err != nil {
			return out, err
		}
		v := r.View
		v.SealedSnapshot = nil
		out.Sessions = append(out.Sessions, v)
	}
	if err = rows.Err(); err != nil {
		return out, err
	}
	rows, err = tx.QueryContext(ctx, `SELECT mode,board,score,elapsed_seconds,achieved_at,rank_seq FROM game_bluewhale_bests WHERE user_id=? ORDER BY mode,board`, user)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var best Best
		if err = rows.Scan(&best.Mode, &best.Board, &best.Score, &best.ElapsedSeconds, &best.AchievedAt, &best.RankSeq); err != nil {
			return out, err
		}
		out.Bests = append(out.Bests, best)
	}
	if len(out.Sessions)+len(out.Bests) > limit {
		return out, host.ErrResourceLimit
	}
	return out, rows.Err()
}
func (s *Service) deleteUser(ctx context.Context, tx *sql.Tx, user, now int64) error {
	rows, err := tx.QueryContext(ctx, `SELECT id FROM game_bluewhale_sessions WHERE user_id=? AND status IN ('playing','sealed') ORDER BY created_at,id`, user)
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return err
	}
	if err = rows.Close(); err != nil {
		return err
	}
	for _, id := range ids {
		r, err := s.load(ctx, tx, id, user)
		if err != nil {
			return err
		}
		r.LastHash = nil
		if err = s.finish(ctx, tx, &r, "cancelled", now); err != nil {
			return err
		}
	}
	actor := startActor(user)
	if _, err = tx.ExecContext(ctx, `DELETE FROM idempotency_records WHERE scope=? AND actor_scope_hash=?`, idempotency.ScopeControlMutation, actor[:]); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM game_bluewhale_bests WHERE user_id=?`, user); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `DELETE FROM game_bluewhale_sessions WHERE user_id=?`, user)
	return err
}
func (s *Service) retain(ctx context.Context, now int64, limit int, _ time.Time) (host.WorkResult, error) {
	var pending bool
	if err := s.readDatabase.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM game_bluewhale_sessions WHERE terminal_at<=?)`, now-retentionSeconds).Scan(&pending); err != nil || !pending {
		return host.WorkResult{}, err
	}
	tx, err := s.database.BeginTx(ctx, nil)
	if err != nil {
		return host.WorkResult{}, err
	}
	defer tx.Rollback()
	r, err := tx.ExecContext(ctx, `DELETE FROM game_bluewhale_sessions WHERE id IN (SELECT id FROM game_bluewhale_sessions WHERE terminal_at<=? ORDER BY terminal_at,id LIMIT ?)`, now-retentionSeconds, limit)
	if err != nil {
		return host.WorkResult{}, err
	}
	n, err := r.RowsAffected()
	if err != nil {
		return host.WorkResult{}, err
	}
	out := host.WorkResult{Processed: int(n)}
	if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM game_bluewhale_sessions WHERE terminal_at<=?)`, now-retentionSeconds).Scan(&out.More); err != nil {
		return out, err
	}
	return out, tx.Commit()
}

func (s *Service) registration() maintenance.ContinuationRegistration {
	return maintenance.ContinuationRegistration{
		Authority: func(ctx context.Context, tx *sql.Tx, r maintenance.ContinuationRequest) (bool, error) {
			if r.Kind != "bluewhale_session" || r.Authority != maintenance.ContinuationSession || r.ResourceRef != r.AcceptedRef || (r.Action != "read" && r.Action != "finish" && r.Action != "abandon" && r.Action != "seal" && r.Action != "resume") {
				return false, nil
			}
			now := s.now().Unix()
			var n int
			err := tx.QueryRowContext(ctx, `SELECT count(*) FROM game_bluewhale_sessions g JOIN users u ON u.id=g.user_id JOIN sessions a ON a.user_id=u.id WHERE g.id=? AND u.id=? AND (g.terminal_at IS NULL OR g.terminal_at>?) AND a.token_hash=? AND a.expires_at>? AND a.absolute_expires_at>? AND u.is_admin=0 AND (u.is_banned=0 OR u.banned_until<=?)`, r.ResourceRef, r.ActorUserID, now-retentionSeconds, r.SessionBinding, now, now, now).Scan(&n)
			return n == 1, err
		},
		Snapshot: func(ctx context.Context, tx *sql.Tx, r maintenance.ContinuationRequest) (maintenance.ContinuationSnapshot, error) {
			var revision, expires int64
			err := tx.QueryRowContext(ctx, `SELECT CASE WHEN g.terminal_at IS NULL THEN 1 ELSE 2 END,min(a.expires_at,a.absolute_expires_at) FROM game_bluewhale_sessions g JOIN sessions a ON a.user_id=g.user_id WHERE g.id=? AND a.token_hash=?`, r.ResourceRef, r.SessionBinding).Scan(&revision, &expires)
			return maintenance.ContinuationSnapshot{Revision: strconv.FormatInt(revision, 10), ExpiresAt: &expires, Payload: game.ConfigJSON(struct {
				ID string `json:"id"`
			}{r.ResourceRef})}, err
		},
	}
}
func (s *Service) authorizeExisting(ctx context.Context, tx *sql.Tx, r record, i Identity, action string) error {
	var enabled bool
	if err := tx.QueryRowContext(ctx, `SELECT enabled FROM maintenance_state WHERE id=1`).Scan(&enabled); err != nil {
		return err
	}
	if !enabled {
		return nil
	}
	snapshot, err := s.continuation.AuthorizeContinuation(ctx, tx, maintenance.ContinuationRequest{Kind: "bluewhale_session", Authority: maintenance.ContinuationSession, AcceptedRef: r.ID, ActorUserID: i.UserID, SessionBinding: i.SessionBinding, ResourceRef: r.ID, Action: action})
	if err != nil {
		return err
	}
	revision := "1"
	if r.TerminalAt != nil {
		revision = "2"
	}
	if snapshot.ExpiresAt == nil || *snapshot.ExpiresAt <= s.now().Unix() || snapshot.Revision != revision {
		return maintenance.ErrContinuationDenied
	}
	return nil
}

func (s *Service) validate(ctx context.Context) error {
	var invalid bool
	err := s.readDatabase.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM game_bluewhale_sessions WHERE status IN ('playing','sealed') AND
 ((price_milli>0 OR first_reward_milli>0)<>(ledger_rows_remaining<>zeroblob(16)) OR
 (price_milli>0)<>(entry_operation_id IS NOT NULL)))`).Scan(&invalid)
	if err == nil && invalid {
		return host.ErrInvariant
	}
	return err
}
