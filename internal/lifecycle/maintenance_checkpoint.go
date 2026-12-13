package lifecycle

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/worker"
)

const (
	lifecycleRecoveryWorkerKey  = "lifecycle_recovery_v1"
	lifecycleRetentionWorkerKey = worker.RetentionKey
)

func (coordinator *Coordinator) recoveryDue(ctx context.Context, decisionNow int64, beforeRetention bool) (bool, error) {
	checkpoint, err := coordinator.loadOrInitializeWorker(ctx, lifecycleRecoveryWorkerKey, decisionNow)
	if err != nil {
		return false, err
	}
	// A regular retention pass can bring a healthy sweep forward. It must
	// not override a failed worker's backoff or invariant stop.
	return checkpoint.NextAttemptAt <= decisionNow || beforeRetention && checkpoint.LastError == worker.ErrorNone, nil
}

func (coordinator *Coordinator) loadOrInitializeWorker(
	ctx context.Context,
	workerKey string,
	decisionNow int64,
) (_ worker.Checkpoint, resultErr error) {
	if coordinator == nil || ctx == nil || workerKey == "" || decisionNow < 0 || decisionNow > maximumUnixSecond {
		return worker.Checkpoint{}, ErrInvalid
	}
	checkpoint, err := worker.Load(ctx, coordinator.readDB, workerKey)
	if !errors.Is(err, sql.ErrNoRows) {
		return checkpoint, err
	}
	tx, finish, err := observability.BeginMeasuredTx(ctx, coordinator.database, nil, "lifecycle_checkpoint")
	if err != nil {
		return worker.Checkpoint{}, fmt.Errorf("lifecycle: begin worker checkpoint: %w", err)
	}
	defer func() { finish(resultErr) }()
	checkpoint, err = worker.Initialize(ctx, tx, worker.Checkpoint{
		WorkerKey: workerKey, Cursor: "", Generation: 1,
		NextAttemptAt: 0, UpdatedAt: decisionNow,
	})
	if err != nil {
		return worker.Checkpoint{}, fmt.Errorf("lifecycle: load worker checkpoint: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return worker.Checkpoint{}, fmt.Errorf("lifecycle: commit worker checkpoint: %w", err)
	}
	return checkpoint, nil
}

func (coordinator *Coordinator) recordWorkerOutcome(
	ctx context.Context,
	workerKey string,
	decisionNow int64,
	runErr error,
) (resultErr error) {
	if ctx != nil && ctx.Err() != nil {
		return nil
	}
	previous, err := coordinator.loadOrInitializeWorker(ctx, workerKey, decisionNow)
	if err != nil {
		return err
	}
	return coordinator.completeWorker(ctx, previous, decisionNow, runErr)
}

// Retention passes use the snapshot read before starting work. A concurrent
// administrator resume must never be lost to a late result from an older pass.
func (coordinator *Coordinator) completeWorker(ctx context.Context, previous worker.Checkpoint, decisionNow int64, runErr error) (resultErr error) {
	if ctx.Err() != nil {
		return nil
	}
	// The regular cadence follows the frozen cutoff. Record the actual
	// end of the pass for alerts and retries: another domain may have
	// spent longer clearing its backlog than the entire backoff.
	finishedAt := max(decisionNow, coordinator.now().Unix())
	workerKey := previous.WorkerKey
	var next worker.Checkpoint
	var err error
	stages, primary := failureStages(runErr)
	if runErr == nil {
		interval := MaintenanceInterval
		if workerKey == lifecycleRecoveryWorkerKey {
			interval = WorkerSweepInterval
		}
		nextAt := decisionNow + int64(interval.Seconds())
		if nextAt < decisionNow || nextAt > maximumUnixSecond {
			nextAt = maximumUnixSecond
		}
		next, err = worker.Advance(previous, previous.Cursor, previous.Generation, nextAt, finishedAt)
		if err == nil {
			// Only a completed lifecycle pass establishes the last success.
			next.LastSuccessAt = &finishedAt
		}
	} else {
		next, err = worker.Retry(previous, classifyLifecycleWorkerError(primary.err), finishedAt)
	}
	if err != nil {
		return fmt.Errorf("lifecycle: build worker checkpoint: %w", err)
	}
	if workerKey == lifecycleRetentionWorkerKey {
		next.Generation++
		next.Cursor = ""
		if len(stages) > 0 {
			failures := make([]worker.RetentionFailure, 0, len(stages))
			nextAt := decisionNow + int64(MaintenanceInterval.Seconds())
			for _, stage := range stages {
				code := stage.failureCode()
				failures = append(failures, worker.RetentionFailure{Domain: stage.domain, Code: code})
				if code != string(worker.ErrorInvariant) {
					nextAt = finishedAt + worker.RetryDelay(next.AttemptCount)
				}
			}
			body, err := json.Marshal(failures)
			if err != nil {
				return err
			}
			next.Cursor = string(body)
			// Only the failed invariant's domain stops. Healthy adapters keep
			// their six-hour sweep, and transient failures still get backoff.
			next.NextAttemptAt = min(maximumUnixSecond, nextAt)
		}
	}
	tx, finish, err := observability.BeginMeasuredTx(ctx, coordinator.database, nil, "lifecycle_checkpoint")
	if err != nil {
		return fmt.Errorf("lifecycle: begin worker outcome: %w", err)
	}
	defer func() { finish(resultErr) }()
	swapped, err := worker.CompareAndSet(ctx, tx, previous, next)
	if err != nil {
		return fmt.Errorf("lifecycle: update worker checkpoint: %w", err)
	}
	if !swapped {
		return ErrConflict
	}
	if runErr == nil {
		if _, err := tx.ExecContext(ctx, `UPDATE admin_alerts
SET resolved=1,resolved_at=COALESCE(resolved_at,?),resolution_kind='worker_recovered'
WHERE kind='worker_checkpoint_failed' AND ref=? AND resolved=0`, finishedAt, workerKey); err != nil {
			return fmt.Errorf("lifecycle: resolve worker alert: %w", err)
		}
	} else {
		message := "Account lifecycle worker failed: " + string(next.LastError)
		phase, domain := "recovery", "coordinator"
		if workerKey == lifecycleRetentionWorkerKey {
			phase = "retention"
		}
		if primary.domain != "" {
			phase, domain = primary.phase, primary.domain
		}
		type target struct {
			Kind string `json:"kind"`
			ID   string `json:"id"`
		}
		type fact struct {
			Key   string `json:"key"`
			Value string `json:"value"`
		}
		facts := []fact{
			{Key: "worker_module", Value: "account_lifecycle"},
			{Key: "worker_stage", Value: phase},
			{Key: "worker_domain", Value: domain},
			{Key: "safe_error_code", Value: string(next.LastError)},
			{Key: "retry_attempt", Value: fmt.Sprint(next.AttemptCount)},
		}
		for _, stage := range stages {
			reason := stage.failureCode()
			if len(facts) < 32 && (stage.domain != domain || reason != string(next.LastError)) {
				facts = append(facts, fact{Key: "worker_failure", Value: stage.domain + " / " + reason})
			}
		}
		contextBody, err := json.Marshal(struct {
			Targets []target `json:"targets"`
			Facts   []fact   `json:"occurred_facts"`
		}{
			Targets: []target{{Kind: "worker_checkpoint", ID: workerKey}},
			Facts:   facts,
		})
		if err != nil {
			return fmt.Errorf("lifecycle: encode worker alert: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO admin_alerts(kind,message,ref,created_at,resolved,context_version,context_json)
SELECT 'worker_checkpoint_failed',?,?,?,0,1,?
WHERE NOT EXISTS(SELECT 1 FROM admin_alerts
 WHERE kind='worker_checkpoint_failed' AND ref=? AND resolved=0)`, message, workerKey, finishedAt, string(contextBody), workerKey); err != nil {
			return fmt.Errorf("lifecycle: write worker alert: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("lifecycle: commit worker outcome: %w", err)
	}
	return nil
}

// A joined error can contain failures from several adapters. Select the
// primary stage and its classification as a pair, in stable execution order.
func failureStages(err error) ([]lifecycleStageError, lifecycleStageError) {
	var stages []lifecycleStageError
	var visit func(error)
	visit = func(e error) {
		switch v := e.(type) {
		case lifecycleStageError:
			stages = append(stages, v)
		case interface{ Unwrap() []error }:
			for _, child := range v.Unwrap() {
				visit(child)
			}
		case interface{ Unwrap() error }:
			visit(v.Unwrap())
		}
	}
	visit(err)
	selected := lifecycleStageError{err: err}
	for _, stage := range stages {
		if selected.domain == "" || classifyLifecycleWorkerError(stage.err) == worker.ErrorInvariant ||
			(classifyLifecycleWorkerError(stage.err) == worker.ErrorDBBusy && classifyLifecycleWorkerError(selected.err) == worker.ErrorRetryable) {
			selected = stage
		}
		if errors.Is(selected.err, ErrInvariant) {
			break
		}
	}
	return stages, selected
}

func (stage lifecycleStageError) failureCode() string {
	class := classifyLifecycleWorkerError(stage.err)
	if class == worker.ErrorRetryable && errors.Is(stage.err, context.DeadlineExceeded) {
		return "deadline_exceeded"
	}
	return string(class)
}

func classifyLifecycleWorkerError(err error) worker.ErrorClass {
	if errors.Is(err, ErrInvariant) {
		return worker.ErrorInvariant
	}
	message := strings.ToLower(err.Error())
	if strings.Contains(message, "database is locked") || strings.Contains(message, "database is busy") ||
		strings.Contains(message, "sqlite_busy") || strings.Contains(message, "sql_busy") {
		return worker.ErrorDBBusy
	}
	return worker.ErrorRetryable
}
