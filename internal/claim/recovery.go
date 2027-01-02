package claim

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
)

// RecoverNonterminal is the startup recovery rail. It must run before the
// listener accepts new work: claimed attempts are released, dispatched
// attempts are conservatively committed as unknown synthetic attempts, and
// requests whose claims are all terminal receive an independent caller result.
func (s *Service) RecoverNonterminal(ctx context.Context, limit int) (RecoveryReport, error) {
	if s == nil || s.db == nil || ctx == nil || limit < 1 || limit > MaxRecoveryBatch {
		return RecoveryReport{}, ErrInvalidInput
	}
	at, err := s.nowUnix()
	if err != nil {
		return RecoveryReport{}, err
	}
	report, err := s.RecoverNonterminalAt(ctx, at, limit, time.Time{})
	if err != nil {
		return report, err
	}
	maintenance, err := s.MaintainOrphanSecretsAt(ctx, at, limit, time.Time{})
	if err != nil {
		return report, err
	}
	report.MarkedOrphans = maintenance.Marked
	report.DeletedOrphans = maintenance.Deleted
	report.More = report.More || maintenance.More
	return report, nil
}

// RecoverNonterminalAt recovers only claim and logical-request state using one
// caller-supplied decision time. Secret retention is deliberately a separate
// lifecycle slot. At most limit claims and requests are terminalized.
func (s *Service) RecoverNonterminalAt(
	ctx context.Context,
	decisionNow int64,
	limit int,
	budgetDeadline time.Time,
) (RecoveryReport, error) {
	if s == nil || s.db == nil || ctx == nil || decisionNow < 0 || decisionNow > maxUnixSecond ||
		limit < 1 || limit > MaxRecoveryBatch {
		return RecoveryReport{}, ErrInvalidInput
	}
	workerCtx, cancel := recoveryBudgetContext(ctx, budgetDeadline)
	defer cancel()

	var report RecoveryReport
	for report.ReleasedClaims+report.CommittedClaims < limit {
		state, err := s.recoverOneClaimAt(workerCtx, decisionNow)
		if errors.Is(err, sql.ErrNoRows) {
			break
		}
		if err != nil {
			return report, err
		}
		if state == StateReleased {
			report.ReleasedClaims++
		} else {
			report.CommittedClaims++
		}
	}
	for report.ReleasedClaims+report.CommittedClaims+report.CompletedRequests < limit {
		completed, err := s.recoverOneRequestAt(workerCtx, decisionNow)
		if errors.Is(err, sql.ErrNoRows) {
			break
		}
		if err != nil {
			return report, err
		}
		if completed {
			report.CompletedRequests++
		}
	}
	more, err := s.hasClaimRecoveryWork(workerCtx)
	if err != nil {
		return report, err
	}
	report.More = more
	return report, nil
}

func (s *Service) recoverOneClaimAt(ctx context.Context, at int64) (ClaimState, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", fmt.Errorf("claim: begin claim recovery: %w", err)
	}
	defer tx.Rollback()
	var claimID string
	if err := tx.QueryRowContext(ctx, `SELECT id FROM dispatch_claims
WHERE state IN ('claimed','dispatched') ORDER BY claim_now,id LIMIT 1`).Scan(&claimID); err != nil {
		return "", err
	}
	record, err := loadClaimTx(ctx, tx, claimID)
	if err != nil {
		return "", err
	}
	switch record.state {
	case StateClaimed:
		if _, err := s.releaseClaimWithOriginTx(ctx, tx, record, at, connectorcontract.OriginRecoveryUnknown); err != nil {
			return "", err
		}
	case StateDispatched:
		outcome := AttemptOutcome{
			StreakDisposition: connectorcontract.StreakNeutral, FailureOrigin: connectorcontract.OriginRecoveryUnknown,
			Kind: ResultSynthetic, UpstreamStatus: 502, Diagnostic: "dispatch outcome unavailable after restart",
		}
		if record.purpose == PurposeCharity {
			var acceptedStream, acceptedHint bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM dispatch_response_starts WHERE claim_id=?1 AND http_status=200), EXISTS(SELECT 1 FROM dispatch_retry_after_observations WHERE claim_id=?1 AND http_status=200)`, record.claimID).Scan(&acceptedStream, &acceptedHint); err != nil {
				return "", err
			}
			if acceptedStream || acceptedHint || record.backoffAccepted.Valid {
				outcome.Kind, outcome.UpstreamStatus = ResultResponse, 200
				outcome.StreakDisposition = connectorcontract.StreakSuccess
				outcome.Diagnostic = "upstream response outcome unavailable after restart"
				if acceptedStream {
					outcome.Diagnostic = "upstream stream outcome unavailable after restart"
				}
			}
			// A Google 429 interrupted before body classification retains
			// the ordinary scope of its real, persisted Retry-After header.
			if googleQuotaResponse(record, 429) {
				outcome, err = retryAfterOutcomeTx(ctx, tx, record, outcome, at)
				if err != nil {
					return "", err
				}
			}
		}
		if _, err := s.completeAttemptTx(ctx, tx, record, candidateSnapshot{
			endpointID:    record.currentEndpoint,
			endpointKeyID: record.endpointKeyID,
			connectorType: record.connectorType,
			baseURL:       record.baseURL,
			upstreamModel: record.upstreamModel,
		}, outcome, at); err != nil {
			return "", err
		}
	default:
		return "", ErrConflict
	}
	if err := tx.Commit(); err != nil {
		return "", fmt.Errorf("claim: commit claim recovery: %w", err)
	}
	if record.state == StateClaimed {
		return StateReleased, nil
	}
	return StateCommitted, nil
}

const requestRecoveryCandidateSQL = `SELECT r.id FROM logical_requests r
WHERE r.state IN ('accepted','running')
AND NOT EXISTS(SELECT 1 FROM dispatch_claims c
               WHERE c.logical_request_id=r.id AND c.state IN ('claimed','dispatched'))
ORDER BY r.created_at,r.id LIMIT 1`

func (s *Service) recoverOneRequestAt(ctx context.Context, at int64) (bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, fmt.Errorf("claim: begin request recovery: %w", err)
	}
	defer tx.Rollback()
	var requestID string
	if err := tx.QueryRowContext(ctx, requestRecoveryCandidateSQL).Scan(&requestID); err != nil {
		return false, err
	}
	request, err := loadRequestTx(ctx, tx, requestID)
	if err != nil {
		return false, err
	}
	var dispatched, debugLive int
	if err := tx.QueryRowContext(ctx, `SELECT
EXISTS(SELECT 1 FROM dispatch_claims WHERE logical_request_id=? AND dispatched_at IS NOT NULL),
EXISTS(SELECT 1 FROM dispatch_claims WHERE logical_request_id=? AND purpose='debug_live')`,
		requestID, requestID).Scan(&dispatched, &debugLive); err != nil {
		return false, fmt.Errorf("claim: classify request recovery: %w", err)
	}
	input := CompleteRequestInput{RequestID: requestID}
	if request.Route == RouteDiscovery {
		input.Caller = CallerResult{Class: ResultSuccess, Status: 202}
		input.Disposition = AccountingNone
	} else {
		input.Caller = CallerResult{
			Class:     ResultFailed,
			Status:    503,
			ErrorCode: httperr.CodeServiceUnavailable,
		}
		input.Disposition = AccountingRelease
		if dispatched != 0 {
			input.Caller.Status = 502
			input.Caller.ErrorCode = httperr.CodeUpstream
			if debugLive != 0 {
				input.Caller.Status = 422
				input.Caller.ErrorCode = httperr.CodeDebugLiveCancelled
			}
			input.Disposition = AccountingCommit
			input.ActualChargeMilli = request.ReservedMilli
		}
	}
	if _, err := s.completeRequestTx(ctx, tx, request, input, at); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, fmt.Errorf("claim: commit request recovery: %w", err)
	}
	return true, nil
}

// MaintainOrphanSecrets marks unreachable credential rows and removes rows at
// the exact one-hour boundary. The batch covers at most limit rows in one
// transaction; due deletion is prioritized over new marking.
func (s *Service) MaintainOrphanSecrets(ctx context.Context, limit int) (MaintenanceReport, error) {
	if s == nil || s.db == nil || ctx == nil || limit < 1 || limit > MaxRecoveryBatch {
		return MaintenanceReport{}, ErrInvalidInput
	}
	at, err := s.nowUnix()
	if err != nil {
		return MaintenanceReport{}, err
	}
	return s.MaintainOrphanSecretsAt(ctx, at, limit, time.Time{})
}

// MaintainOrphanSecretsAt marks unreachable credential rows and deletes rows
// that have been orphaned for at least one hour at the frozen decision time.
// Deletion remains ahead of marking and the combined batch never exceeds
// limit. A zero budget deadline is reserved for the compatibility wrapper;
// lifecycle always supplies an explicit deadline.
func (s *Service) MaintainOrphanSecretsAt(
	ctx context.Context,
	decisionNow int64,
	limit int,
	budgetDeadline time.Time,
) (MaintenanceReport, error) {
	if s == nil || s.db == nil || ctx == nil || decisionNow < 0 || decisionNow > maxUnixSecond ||
		limit < 1 || limit > MaxRecoveryBatch {
		return MaintenanceReport{}, ErrInvalidInput
	}
	workerCtx, cancel := recoveryBudgetContext(ctx, budgetDeadline)
	defer cancel()

	threshold := int64(-1)
	if decisionNow >= int64(OrphanSecretTTL.Seconds()) {
		threshold = decisionNow - int64(OrphanSecretTTL.Seconds())
	}
	// Empty passes do not need the writer. Work appearing after this snapshot
	// is handled by the next pass; mutations below recheck live references.
	pending, err := hasOrphanSecretWork(workerCtx, s.readDB, threshold)
	if err != nil || !pending {
		return MaintenanceReport{}, err
	}
	tx, err := s.db.BeginTx(workerCtx, nil)
	if err != nil {
		return MaintenanceReport{}, fmt.Errorf("claim: begin credential maintenance: %w", err)
	}
	defer tx.Rollback()
	deletedResult, err := tx.ExecContext(workerCtx, `DELETE FROM endpoint_key_secrets
WHERE id IN (
 SELECT id FROM endpoint_key_secrets
 WHERE orphaned_at IS NOT NULL AND orphaned_at<=?
   AND NOT EXISTS(SELECT 1 FROM secret_live_references live WHERE live.secret_ref_id=endpoint_key_secrets.id)
 ORDER BY orphaned_at,id LIMIT ?
)`, threshold, limit)
	if err != nil {
		return MaintenanceReport{}, fmt.Errorf("claim: delete expired orphan credentials: %w", err)
	}
	deleted, err := deletedResult.RowsAffected()
	if err != nil {
		return MaintenanceReport{}, fmt.Errorf("claim: count deleted credentials: %w", err)
	}
	remaining := limit - int(deleted)
	marked := int64(0)
	if remaining > 0 {
		markedResult, err := tx.ExecContext(workerCtx, `UPDATE endpoint_key_secrets SET orphaned_at=?
WHERE id IN (
 SELECT id FROM endpoint_key_secrets
 WHERE orphaned_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM secret_live_references live WHERE live.secret_ref_id=endpoint_key_secrets.id)
 ORDER BY id LIMIT ?
) AND orphaned_at IS NULL`, decisionNow, remaining)
		if err != nil {
			return MaintenanceReport{}, fmt.Errorf("claim: mark orphan credentials: %w", err)
		}
		marked, err = markedResult.RowsAffected()
		if err != nil {
			return MaintenanceReport{}, fmt.Errorf("claim: count orphan credentials: %w", err)
		}
	}
	more, err := hasOrphanSecretWork(workerCtx, tx, threshold)
	if err != nil {
		return MaintenanceReport{}, err
	}
	if err := tx.Commit(); err != nil {
		return MaintenanceReport{}, fmt.Errorf("claim: commit credential maintenance: %w", err)
	}
	return MaintenanceReport{Marked: int(marked), Deleted: int(deleted), More: more}, nil
}

const claimRecoveryPendingSQL = `SELECT
EXISTS(SELECT 1 FROM dispatch_claims WHERE state IN ('claimed','dispatched'))
OR EXISTS(SELECT 1 FROM logical_requests WHERE state IN ('accepted','running'))`

func (s *Service) hasClaimRecoveryWork(ctx context.Context) (bool, error) {
	var pending int
	err := s.readDB.QueryRowContext(ctx, claimRecoveryPendingSQL).Scan(&pending)
	if err != nil {
		return false, fmt.Errorf("claim: inspect recovery backlog: %w", err)
	}
	return pending != 0, nil
}

type orphanSecretReader interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func hasOrphanSecretWork(ctx context.Context, reader orphanSecretReader, threshold int64) (bool, error) {
	// Check the common case using two covering indexes. The credentials
	// CHECK constraint requires deleted rows to have no current version,
	// so a match implies the first branch of credential_version_live_references.
	// All other cases still need the full view, including in-flight claims.
	var pending int
	if err := reader.QueryRowContext(ctx, `SELECT EXISTS(
 SELECT 1 FROM endpoint_key_secrets s
 WHERE (s.orphaned_at IS NULL OR s.orphaned_at<=?)
   AND NOT EXISTS(
     SELECT 1 FROM credential_versions v JOIN credentials c ON c.current_version_id=v.id
     WHERE v.secret_ref_id=s.id
   )
   AND NOT EXISTS(SELECT 1 FROM secret_live_references live WHERE live.secret_ref_id=s.id)
)`, threshold).Scan(&pending); err != nil {
		return false, fmt.Errorf("claim: inspect orphan credential backlog: %w", err)
	}
	return pending == 1, nil
}

func recoveryBudgetContext(ctx context.Context, deadline time.Time) (context.Context, context.CancelFunc) {
	if deadline.IsZero() {
		return ctx, func() {}
	}
	return context.WithDeadline(ctx, deadline)
}
