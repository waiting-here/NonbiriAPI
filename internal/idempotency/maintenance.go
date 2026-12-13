package idempotency

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

const maximumMaintenanceBatch = 100

// Both branches use the same covering index. The compound order merges them
// with accepted rows first, without reading live completed response bodies.
const recoveryBatchSelector = `
 SELECT rowid FROM (
  SELECT rowid,state,expires_at
  FROM idempotency_records WHERE state='accepted'
  UNION ALL
  SELECT rowid,state,expires_at
  FROM idempotency_records WHERE state='completed' AND expires_at<=?
  ORDER BY state,expires_at,rowid
  LIMIT ?
 )`

const recoveryRemainingQuery = `SELECT EXISTS(
 SELECT 1 FROM idempotency_records WHERE state='accepted'
) OR EXISTS(SELECT 1 FROM idempotency_records WHERE expires_at<=?)
 OR EXISTS(SELECT 1 FROM resource_operation_status WHERE expires_at<=?)`

// Model refresh starts its replay window at admission and gets a full window
// after completion for the technical header. Results live in discovery_runs.
// Leave every other kind to its domain owner and never cascade to diagnostics
// or image data. ?1 is decisionNow, ?2 is the completion cutoff.
const expiredDiscoveryHeaders = `
 SELECT o.id FROM accepted_operations o
 WHERE o.kind='model_discovery' AND o.state='completed' AND o.checkpoint=''
 AND o.created_at<=?2 AND o.terminal_at<=?2
 AND NOT EXISTS(SELECT 1 FROM request_error_bodies WHERE operation_id=o.id)
 AND NOT EXISTS(SELECT 1 FROM image_model_refreshes WHERE operation_id=o.id)
 AND NOT EXISTS(SELECT 1 FROM image_upstream_resume_audits WHERE operation_id=o.id)
 AND NOT EXISTS(SELECT 1 FROM discovery_runs
  WHERE operation_id=o.id AND (state='checking' OR completed_at>?2))
 AND NOT EXISTS(SELECT 1 FROM resource_operation_status r
  WHERE r.user_id=o.actor_user_id AND r.expires_at>?1 AND r.stage IN ('catalog_refresh','source_refresh')
  AND json_extract(r.result_json,'$.operation_id')=o.id)
 AND o.id NOT IN (
  SELECT t.operation_id FROM dispatch_claims c INDEXED BY idx_dispatch_claims_due
  CROSS JOIN dispatch_claim_targets t ON t.claim_id=c.id
  WHERE c.state IN ('claimed','dispatched') AND t.operation_id IS NOT NULL
 )`

const retentionRemainingQuery = `SELECT CASE WHEN EXISTS(
 SELECT 1 FROM idempotency_records WHERE expires_at<=?1
) OR EXISTS(SELECT 1 FROM resource_operation_status WHERE expires_at<=?1)
 THEN 1 ELSE EXISTS(` + expiredDiscoveryHeaders + `) END`

// MaintenanceResult is the closed, bounded outcome consumed by lifecycle.
// More reports whether another row matching the same frozen decision time
// remained after this transaction committed.
type MaintenanceResult struct {
	Processed int
	More      bool
}

// Maintenance owns the all-scope idempotency recovery and retention queries.
// Mutation services continue to own replay authorization and domain work.
type Maintenance struct {
	database *sql.DB
	readDB   *sql.DB
}

func NewMaintenance(database *sql.DB, readers ...*sql.DB) *Maintenance {
	reader := database
	if len(readers) > 0 && readers[0] != nil {
		reader = readers[0]
	}
	return &Maintenance{database: database, readDB: reader}
}

// Recover removes visible in-progress rows and records whose fixed replay
// window has expired. A legitimate mutation completes its accepted row in the
// same transaction, so a committed accepted row cannot represent replayable
// domain success. Completed rows inside their frozen replay window are untouched.
func (maintenance *Maintenance) Recover(
	ctx context.Context,
	decisionNow int64,
	limit int,
	budgetDeadline time.Time,
) (MaintenanceResult, error) {
	return maintenance.deleteBatch(ctx, decisionNow, limit, budgetDeadline, maintenanceRecovery)
}

// Retain removes records at the exact fixed-window boundary across every
// canonical scope. Domain completion never refreshes expires_at.
func (maintenance *Maintenance) Retain(
	ctx context.Context,
	decisionNow int64,
	limit int,
	budgetDeadline time.Time,
) (MaintenanceResult, error) {
	return maintenance.deleteBatch(ctx, decisionNow, limit, budgetDeadline, maintenanceRetention)
}

type maintenanceOperation uint8

const (
	maintenanceRecovery maintenanceOperation = iota + 1
	maintenanceRetention
)

func (maintenance *Maintenance) deleteBatch(
	ctx context.Context,
	decisionNow int64,
	limit int,
	budgetDeadline time.Time,
	operation maintenanceOperation,
) (MaintenanceResult, error) {
	if maintenance == nil || maintenance.database == nil || ctx == nil ||
		decisionNow < 0 || decisionNow > maxUnixSecond ||
		limit < 1 || limit > maximumMaintenanceBatch || budgetDeadline.IsZero() {
		return MaintenanceResult{}, errors.New("idempotency maintenance input is invalid")
	}

	workerCtx, cancel := context.WithDeadline(ctx, budgetDeadline)
	defer cancel()
	var remainingQuery string
	cutoff := decisionNow
	switch operation {
	case maintenanceRecovery:
		remainingQuery = recoveryRemainingQuery
	case maintenanceRetention:
		remainingQuery = retentionRemainingQuery
		cutoff -= ReplayWindowSeconds
	default:
		return MaintenanceResult{}, errors.New("idempotency maintenance operation is invalid")
	}
	// Empty sweeps must not wait for or occupy the shared writer. A row
	// committed after this probe is picked up by the next bounded sweep.
	var pending bool
	if err := maintenance.readDB.QueryRowContext(workerCtx, remainingQuery, decisionNow, cutoff).Scan(&pending); err != nil {
		return MaintenanceResult{}, fmt.Errorf("check idempotency maintenance work: %w", err)
	}
	if !pending {
		return MaintenanceResult{}, nil
	}
	tx, err := maintenance.database.BeginTx(workerCtx, nil)
	if err != nil {
		return MaintenanceResult{}, fmt.Errorf("begin idempotency maintenance: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var result sql.Result
	switch operation {
	case maintenanceRecovery:
		result, err = tx.ExecContext(workerCtx, `
DELETE FROM idempotency_records
WHERE rowid IN (
`+recoveryBatchSelector+`)`, decisionNow, limit)
	case maintenanceRetention:
		result, err = tx.ExecContext(workerCtx, `
DELETE FROM idempotency_records
WHERE rowid IN (
 SELECT rowid FROM idempotency_records
 WHERE expires_at<=?
 ORDER BY expires_at,rowid
 LIMIT ?
)`, decisionNow, limit)
	default:
		return MaintenanceResult{}, errors.New("idempotency maintenance operation is invalid")
	}
	if err != nil {
		return MaintenanceResult{}, fmt.Errorf("delete idempotency maintenance batch: %w", err)
	}
	processed, err := result.RowsAffected()
	if err != nil {
		return MaintenanceResult{}, fmt.Errorf("observe idempotency maintenance batch: %w", err)
	}
	if processed < 0 || processed > int64(limit) {
		return MaintenanceResult{}, ErrState
	}

	// Resource receipts share the fixed replay window but have their own user
	// cascade. Keep the combined deletion within the existing batch budget.
	projectionResult, err := tx.ExecContext(workerCtx, `
DELETE FROM resource_operation_status
WHERE (actor_scope_hash,key_hash) IN (
 SELECT actor_scope_hash,key_hash FROM resource_operation_status
 WHERE expires_at<=?
 ORDER BY expires_at,actor_scope_hash,key_hash
 LIMIT ?
)`, decisionNow, int64(limit)-processed)
	if err != nil {
		return MaintenanceResult{}, fmt.Errorf("delete expired resource operation receipts: %w", err)
	}
	projectionCount, err := projectionResult.RowsAffected()
	if err != nil {
		return MaintenanceResult{}, fmt.Errorf("observe resource receipt retention: %w", err)
	}
	if projectionCount < 0 || projectionCount > int64(limit)-processed {
		return MaintenanceResult{}, ErrState
	}
	processed += projectionCount

	// Use only the scheduled retention pass and its remaining batch budget.
	if operation == maintenanceRetention && processed < int64(limit) {
		result, err := tx.ExecContext(workerCtx, `
DELETE FROM accepted_operations WHERE kind='model_discovery' AND id IN (`+expiredDiscoveryHeaders+`
 ORDER BY o.created_at,o.id LIMIT ?3
)`, decisionNow, cutoff, int64(limit)-processed)
		if err != nil {
			return MaintenanceResult{}, fmt.Errorf("delete expired discovery headers: %w", err)
		}
		count, err := result.RowsAffected()
		if err != nil {
			return MaintenanceResult{}, fmt.Errorf("observe discovery header retention: %w", err)
		}
		if count < 0 || count > int64(limit)-processed {
			return MaintenanceResult{}, ErrState
		}
		processed += count
	}

	var more int
	err = tx.QueryRowContext(workerCtx, remainingQuery, decisionNow, cutoff).Scan(&more)
	if err != nil {
		return MaintenanceResult{}, fmt.Errorf("check remaining idempotency maintenance work: %w", err)
	}
	if more != 0 && more != 1 {
		return MaintenanceResult{}, ErrState
	}
	if err := tx.Commit(); err != nil {
		return MaintenanceResult{}, fmt.Errorf("commit idempotency maintenance: %w", err)
	}
	return MaintenanceResult{Processed: int(processed), More: more == 1}, nil
}
