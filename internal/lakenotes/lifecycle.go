package lakenotes

import (
	"context"
	"database/sql"
	"strings"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/game/host"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/lifecycle"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
)

// pauseTx updates the authoritative controller columns. Decode overlays them
// on the last exact simulation snapshot; no unacknowledged tick is replayed.
func (s *Service) pauseTx(ctx context.Context, tx *sql.Tx, nowNS int64, where string, args []any) error {
	elapsed := "active_elapsed_ns+max(0,min(lease_until_ns,?)-active_started_at_ns)"
	params := []any{nowNS, nowNS / int64(time.Second)}
	query := "UPDATE lake_notes_casts SET active_elapsed_ns=" + elapsed + ",active_started_at_ns=NULL,lease_until_ns=NULL,paused=1,held=0,revision=revision+1,updated_at=? WHERE paused=0 AND phase IN ('waiting','playing')"
	if where != "" {
		query += " AND (" + where + ")"
		params = append(params, args...)
	}
	_, e := tx.ExecContext(ctx, query, params...)
	return e
}

// The caller supplies its transaction's admission result. Pausing changes cast
// controller columns, so a cast must be read after this operation.
func (s *Service) expireUserTx(ctx context.Context, tx *sql.Tx, user int64, now time.Time, closed bool) (resultErr error) {
	finish := lakePhase(ctx, "expire")
	defer func() { finish(resultErr) }()
	where := "user_id=? AND lease_until_ns<=?"
	args := []any{user, now.UnixNano()}
	if closed {
		where = "user_id=?"
		args = []any{user}
	}
	return s.pauseTx(ctx, tx, now.UnixNano(), where, args)
}
func (s *Service) PreparePauseTx(ctx context.Context, tx *sql.Tx, now int64) (host.Finalizer, error) {
	return nil, s.pauseTx(ctx, tx, now*int64(time.Second), "", nil)
}
func (s *Service) PrepareMaintenanceTx(ctx context.Context, tx *sql.Tx, now int64) (host.Finalizer, error) {
	return s.PreparePauseTx(ctx, tx, now)
}
func (s *Service) PrepareBanTx(ctx context.Context, tx *sql.Tx, user, now int64) (host.Finalizer, error) {
	return nil, s.pauseTx(ctx, tx, now*int64(time.Second), "user_id=?", []any{user})
}
func (s *Service) PrepareDeleteTx(ctx context.Context, tx *sql.Tx, user, now int64) (host.Finalizer, error) {
	if user <= 0 {
		return nil, ErrInvalid
	}
	actor, e := idempotency.ActorScopeHash("user", rev(user))
	if e != nil {
		return nil, e
	}
	if _, e = tx.ExecContext(ctx, "DELETE FROM idempotency_records WHERE scope=? AND actor_scope_hash=?", string(idempotency.ScopeLakeNotes), actor[:]); e != nil {
		return nil, e
	}
	for _, table := range []string{"lake_notes_exchange_receipts", "lake_notes_entitlements", "lake_notes_casts", "lake_notes_profiles"} {
		if _, e = tx.ExecContext(ctx, "DELETE FROM "+table+" WHERE user_id=?", user); e != nil {
			return nil, e
		}
	}
	return nil, nil
}
func (s *Service) RecoverBeforeListener(ctx context.Context, now int64, limit int, budget time.Duration) (_ lifecycle.WorkResult, resultErr error) {
	ctx = context.WithValue(ctx, lakeOperationContextKey{}, "lake_recovery")
	if limit < 1 || limit > lifecycle.WorkerBatchLimit || budget <= 0 || budget > lifecycle.WorkerBudget {
		return lifecycle.WorkResult{}, ErrInvalid
	}
	s.recoveryMu.Lock()
	defer s.recoveryMu.Unlock()
	if s.recovered {
		return lifecycle.WorkResult{}, nil
	}
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	tx, finish, e := observability.BeginMeasuredTx(ctx, s.database, nil, "lake_recovery")
	if e != nil {
		return lifecycle.WorkResult{}, e
	}
	defer func() { finish(resultErr) }()
	rows, e := tx.QueryContext(ctx, recoveryCandidatesSQL, limit+1)
	if e != nil {
		return lifecycle.WorkResult{}, e
	}
	ids := []string{}
	for rows.Next() {
		var id string
		if e = rows.Scan(&id); e != nil {
			rows.Close()
			return lifecycle.WorkResult{}, e
		}
		ids = append(ids, id)
	}
	e = rows.Err()
	rows.Close()
	if e != nil {
		return lifecycle.WorkResult{}, e
	}
	out := lifecycle.WorkResult{More: len(ids) > limit}
	if out.More {
		ids = ids[:limit]
	}
	for _, id := range ids {
		if e = s.cancelCastTx(ctx, tx, id, now); e != nil {
			return out, e
		}
		out.Processed++
	}
	if err := tx.Commit(); err != nil {
		return out, err
	}
	s.recovered = !out.More
	return out, nil
}
func (s *Service) cancelCastTx(ctx context.Context, tx *sql.Tx, id string, now int64) error {
	c, err := scanCastContext(ctx, tx.QueryRowContext(ctx, "SELECT "+castColumns+" FROM lake_notes_casts WHERE id=?", id).Scan)
	if err != nil {
		return err
	}
	if bait := c.state.Snapshot.Bait; bait != "" {
		row, err := profileTx(ctx, tx, c.user, false, now)
		if err != nil {
			return err
		}
		if _, _, err = row.profile.AwardBait(bait, 1); err != nil {
			return err
		}
		if err = saveProfileTx(ctx, tx, c.user, &row, now); err != nil {
			return err
		}
	}
	c.state.Phase = "cancelled"
	c.state.Paused, c.state.Held = true, false
	c.started, c.lease = sql.NullInt64{}, sql.NullInt64{}
	return saveCastTx(ctx, tx, &c, time.Unix(now, 0), struct{}{})
}

const terminalRetentionSeconds = int64(30 * 86400)

func (s *Service) Retain(ctx context.Context, now int64, limit int, budget time.Duration) (_ lifecycle.WorkResult, resultErr error) {
	ctx = context.WithValue(ctx, lakeOperationContextKey{}, "lake_retention")
	if limit < 1 || limit > lifecycle.WorkerBatchLimit || budget <= 0 || budget > lifecycle.WorkerBudget {
		return lifecycle.WorkResult{}, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	tx, finish, e := observability.BeginMeasuredTx(ctx, s.database, nil, "lake_retention")
	if e != nil {
		return lifecycle.WorkResult{}, e
	}
	defer func() { finish(resultErr) }()
	rows, e := tx.QueryContext(ctx, retentionCandidatesSQL, now*int64(time.Second), now-terminalRetentionSeconds, now-idempotency.ReplayWindowSeconds, limit+1)
	if e != nil {
		return lifecycle.WorkResult{}, e
	}
	type item struct {
		id       string
		terminal bool
	}
	items := []item{}
	for rows.Next() {
		var v item
		if e = rows.Scan(&v.id, &v.terminal); e != nil {
			rows.Close()
			return lifecycle.WorkResult{}, e
		}
		items = append(items, v)
	}
	e = rows.Err()
	rows.Close()
	if e != nil {
		return lifecycle.WorkResult{}, e
	}
	out := lifecycle.WorkResult{More: len(items) > limit}
	if out.More {
		items = items[:limit]
	}
	pauseIDs, deleteIDs := []any{}, []any{}
	for _, v := range items {
		if v.terminal {
			deleteIDs = append(deleteIDs, v.id)
		} else {
			pauseIDs = append(pauseIDs, v.id)
		}
	}
	if len(pauseIDs) != 0 {
		where := "id IN (" + strings.TrimSuffix(strings.Repeat("?,", len(pauseIDs)), ",") + ")"
		if e = s.pauseTx(ctx, tx, now*int64(time.Second), where, pauseIDs); e != nil {
			return out, e
		}
	}
	if len(deleteIDs) != 0 {
		query := "DELETE FROM lake_notes_casts WHERE id IN (" + strings.TrimSuffix(strings.Repeat("?,", len(deleteIDs)), ",") + ")"
		if _, e = tx.ExecContext(ctx, query, deleteIDs...); e != nil {
			return out, e
		}
	}
	out.Processed = len(items)
	return out, tx.Commit()
}

// Read active casts through the partial index so retained history does not
// consume the recovery batch's time budget.
const recoveryCandidatesSQL = `SELECT id FROM lake_notes_casts INDEXED BY idx_lake_notes_active_cast_user
WHERE phase IN ('waiting','playing') ORDER BY user_id LIMIT ?`

// Pausing an expired lease and deleting an eligible terminal cast are independent.
// Let the two partial indexes feed the shared limit directly. Ordering by ID
// here would read and sort the entire eligible backlog for every batch.
const retentionCandidatesSQL = `SELECT id,0 FROM lake_notes_casts INDEXED BY idx_lake_notes_live_lease
WHERE paused=0 AND phase IN ('waiting','playing') AND lease_until_ns<=?
UNION ALL
SELECT id,1 FROM lake_notes_casts INDEXED BY idx_lake_notes_cast_retention
WHERE terminal_at<=? AND updated_at<=?
LIMIT ?`
