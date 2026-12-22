package logapi

import (
	"context"
	"fmt"
	"time"
)

// LifecycleRetentionResult reports one bounded request-log aggregate cleanup.
// Processed counts roots; request_attempts follow their root by cascade.
type LifecycleRetentionResult struct {
	RequestLogsDeleted int
	Processed          int
	More               bool
}

const expiredLogCandidates = `SELECT l.id
FROM request_logs l
WHERE l.completed_at IS NOT NULL
  AND l.completed_at<=?
  AND NOT EXISTS(
    SELECT 1 FROM legal_holds h
    WHERE h.object_kind='request_log'
      AND h.object_ref=CAST(l.id AS TEXT)
      AND h.state='active'
  )`

// RetainLifecycleRequestLogs removes terminal request-log aggregates whose
// frozen ordinary deadline has elapsed. Nonterminal and actively held roots
// are never age-cleaned by this seam.
func (repository *Repository) RetainLifecycleRequestLogs(
	ctx context.Context,
	decisionNow int64,
	limit int,
	budgetDeadline time.Time,
) (LifecycleRetentionResult, error) {
	if repository == nil || repository.db == nil || repository.readDB == nil || ctx == nil ||
		decisionNow < 0 || decisionNow > maxUnixSecond || limit < 1 || limit > 100 || budgetDeadline.IsZero() {
		return LifecycleRetentionResult{}, ErrInvalid
	}
	if err := ctx.Err(); err != nil {
		return LifecycleRetentionResult{}, err
	}
	workerCtx, cancel := context.WithDeadline(ctx, budgetDeadline)
	defer cancel()
	if err := workerCtx.Err(); err != nil {
		return LifecycleRetentionResult{}, err
	}

	cutoff := decisionNow - requestLogRetentionSeconds
	// A read can rule out work without waiting for the single writer.
	// Select again inside the delete so newly committed holds take effect.
	ready, err := hasRetainedRequestLogs(workerCtx, repository.readDB, cutoff)
	if err != nil || !ready {
		return LifecycleRetentionResult{}, err
	}

	tx, err := repository.db.BeginTx(workerCtx, nil)
	if err != nil {
		return LifecycleRetentionResult{}, fmt.Errorf("logapi: begin request-log retention: %w", err)
	}
	defer tx.Rollback()

	result, err := tx.ExecContext(workerCtx, `DELETE FROM request_logs WHERE id>0 AND id IN (
`+expiredLogCandidates+` ORDER BY l.completed_at,l.id LIMIT ?)`, cutoff, limit)
	if err != nil {
		return LifecycleRetentionResult{}, fmt.Errorf("logapi: delete retained request logs: %w", err)
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return LifecycleRetentionResult{}, fmt.Errorf("logapi: count retained request logs: %w", err)
	}
	more, err := hasRetainedRequestLogs(workerCtx, tx, cutoff)
	if err != nil {
		return LifecycleRetentionResult{}, err
	}
	// With the same predicate in this transaction, a short batch must
	// drain every candidate. A skipped row would otherwise loop forever.
	if changed < 0 || changed > int64(limit) || more && changed < int64(limit) {
		return LifecycleRetentionResult{}, ErrInvariant
	}
	if err := workerCtx.Err(); err != nil {
		return LifecycleRetentionResult{}, err
	}
	if err := tx.Commit(); err != nil {
		return LifecycleRetentionResult{}, fmt.Errorf("logapi: commit request-log retention: %w", err)
	}
	return LifecycleRetentionResult{
		RequestLogsDeleted: int(changed),
		Processed:          int(changed),
		More:               more,
	}, nil
}

func hasRetainedRequestLogs(ctx context.Context, reader logReadQueryer, cutoff int64) (bool, error) {
	var exists bool
	if err := reader.QueryRowContext(ctx, "SELECT EXISTS("+expiredLogCandidates+")", cutoff).Scan(&exists); err != nil {
		return false, fmt.Errorf("logapi: inspect remaining request-log retention: %w", err)
	}
	return exists, nil
}
