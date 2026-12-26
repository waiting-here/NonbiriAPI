package lifecycle

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/worker"
)

type lifecycleStageError struct {
	phase  string
	domain string
	index  int
	err    error
}

func (stage lifecycleStageError) Error() string {
	if stage.index < 0 {
		return fmt.Sprintf("lifecycle: %s: %v", stage.phase, stage.err)
	}
	return fmt.Sprintf("lifecycle: %s adapter %d (%s): %v", stage.phase, stage.index, stage.domain, stage.err)
}

func (stage lifecycleStageError) Unwrap() error { return stage.err }

// FailureDomain returns the coordinator-owned domain label for a failed phase.
// It does not expose the underlying error, which can contain private data.
func FailureDomain(err error) string {
	_, primary := failureStages(err)
	return primary.domain
}

// RecoverBeforeListener runs the full fixed recovery order synchronously.
// Any failed domain keeps listener startup closed, but later domains are still
// attempted so one failure does not hide another recoverable backlog.
func (coordinator *Coordinator) RecoverBeforeListener(ctx context.Context) error {
	if coordinator == nil {
		return ErrInvalid
	}
	return coordinator.RecoverBeforeListenerAt(ctx, coordinator.now().Unix())
}

// RecoverBeforeListenerAt shares a fixed decision time with startup prerequisites.
// It has the same fail-closed behavior and fixed domain order as ordinary recovery.
func (coordinator *Coordinator) RecoverBeforeListenerAt(ctx context.Context, decisionNow int64) error {
	if coordinator == nil || ctx == nil {
		return ErrInvalid
	}
	if coordinator.closed.Load() {
		return ErrClosed
	}
	runErr := coordinator.runRecovery(ctx, decisionNow)
	return errors.Join(runErr, coordinator.recordWorkerOutcome(ctx, lifecycleRecoveryWorkerKey, decisionNow, runErr))
}

// RunDue merges with an overlapping recovery pass and otherwise serializes
// behind it. A merged caller observes the result of the pass that covered it.
func (coordinator *Coordinator) RunDue(ctx context.Context) error {
	return coordinator.runScheduled(ctx, false)
}

// RunMaintenance performs recovery before the six-hour retention order.
func (coordinator *Coordinator) RunMaintenance(ctx context.Context) error {
	return coordinator.runScheduled(ctx, true)
}

func (coordinator *Coordinator) runScheduled(ctx context.Context, retention bool) error {
	if coordinator == nil || ctx == nil {
		return ErrInvalid
	}
	if coordinator.closed.Load() {
		return ErrClosed
	}
	coordinator.runMu.Lock()
	observedGeneration := coordinator.runGeneration
	coordinator.runMu.Unlock()

	return coordinator.runObservedSchedule(ctx, retention, observedGeneration)
}

// runObservedSchedule covers a caller that arrived at observedGeneration.
// Gate acquisition can happen after that generation has already completed.
func (coordinator *Coordinator) runObservedSchedule(ctx context.Context, retention bool, observedGeneration uint64) error {
	coordinator.runGate.Lock()
	defer coordinator.runGate.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if coordinator.closed.Load() {
		return ErrClosed
	}
	coordinator.runMu.Lock()
	if retention && coordinator.lastRetentionGeneration > observedGeneration {
		result := coordinator.lastRunResult
		coordinator.runMu.Unlock()
		return result
	}
	if !retention && coordinator.lastRecoveryGeneration > observedGeneration {
		result := coordinator.lastRunResult
		coordinator.runMu.Unlock()
		return result
	}
	coordinator.runMu.Unlock()

	now := coordinator.now().Unix()
	var recoveryErr, retentionErr, recoveryStateErr, retentionStateErr error
	runRecovery, runRetention := true, retention
	if now < 0 || now > maximumUnixSecond {
		recoveryErr = ErrInvariant
	} else {
		retentionState, err := coordinator.loadOrInitializeWorker(ctx, lifecycleRetentionWorkerKey, now)
		if err != nil {
			return err
		}
		if !retention {
			runRetention = retentionState.NextAttemptAt <= now
			var dueErr error
			runRecovery, dueErr = coordinator.recoveryDue(ctx, now, runRetention)
			if dueErr != nil {
				return dueErr
			}
			if !runRecovery && !runRetention {
				return nil
			}
		}
		sweep := func(at int64) {
			runRecovery = true
			// Every sweep records its own outcome. Report the latest one so
			// a transient error cannot hide either a later stop or a recovery.
			recoveryErr = coordinator.runRecovery(ctx, at)
			recoveryStateErr = coordinator.recordWorkerOutcome(ctx, lifecycleRecoveryWorkerKey, at, recoveryErr)
		}
		if runRecovery {
			sweep(now)
		}
		if runRetention {
			prior, err := retentionState.RetentionFailures()
			if err != nil {
				return errors.Join(recoveryErr, recoveryStateErr, err)
			}
			if retentionState.LifecycleStatus() == "queued" {
				prior = nil
			}
			// A backlog may take longer than the recovery interval. Check for
			// due work only between transactions, under this same run gate.
			// Recovery gets a new time; the retention cutoff stays frozen.
			const interval = int64(WorkerSweepInterval / time.Second)
			nextCheck := now + interval
			pollRecovery := func() {
				if ctx.Err() != nil || coordinator.closed.Load() {
					return
				}
				at := coordinator.now().Unix()
				if at < nextCheck {
					return
				}
				nextCheck = at + interval
				due, err := coordinator.recoveryDue(ctx, at, false)
				if err != nil {
					recoveryStateErr = err
					return
				}
				if due {
					sweep(at)
					nextCheck = coordinator.now().Unix() + interval
				}
			}
			retentionErr = coordinator.runRetention(ctx, now, prior, pollRecovery)
			retentionStateErr = coordinator.completeWorker(ctx, retentionState, now, retentionErr)
		}
	}
	overall := errors.Join(recoveryErr, recoveryStateErr, retentionErr, retentionStateErr)
	coordinator.runMu.Lock()
	coordinator.runGeneration++
	if runRecovery {
		coordinator.lastRecoveryGeneration = coordinator.runGeneration
		coordinator.lastRecoveryResult = errors.Join(recoveryErr, recoveryStateErr)
	}
	if runRetention {
		coordinator.lastRetentionGeneration = coordinator.runGeneration
		coordinator.lastRetentionResult = overall
	}
	coordinator.lastRunResult = overall
	coordinator.runMu.Unlock()
	return overall
}

func (coordinator *Coordinator) runRecovery(ctx context.Context, decisionNow int64) (resultErr error) {
	finish := observability.DatabaseOperation(ctx, "lifecycle_recovery")
	defer func() { finish(resultErr) }()
	if decisionNow < 0 || decisionNow > maximumUnixSecond {
		return ErrInvariant
	}
	var failures []error
	holds := observability.LifecycleStage(ctx, "recovery", "legal_holds")
	holdErr := coordinator.expireAllDueHolds(ctx, decisionNow)
	holds(holdErr)
	if err := holdErr; err != nil {
		failures = append(failures, lifecycleStageError{phase: "expire legal holds", domain: "legal_holds", index: -1, err: err})
	}
	for index, stage := range coordinator.recovery.ordered() {
		done := observability.LifecycleStage(ctx, "recovery", stage.domain)
		err := drainMaintenanceBatches(ctx, decisionNow, stage.domain, stage.adapter.RecoverBeforeListener)
		done(err)
		if err != nil {
			failures = append(failures, lifecycleStageError{phase: "recovery", domain: stage.domain, index: index, err: err})
		}
	}
	return errors.Join(failures...)
}

func (coordinator *Coordinator) runRetention(ctx context.Context, decisionNow int64, prior []worker.RetentionFailure, pollRecovery func()) (resultErr error) {
	finish := observability.DatabaseOperation(ctx, "lifecycle_retention")
	defer func() { finish(resultErr) }()
	blocked := map[string]bool{}
	for _, failure := range prior {
		if failure.Code == string(worker.ErrorInvariant) {
			blocked[failure.Domain] = true
		}
	}
	// Keep the original stage order for failures even when a slow domain
	// fails in a later round. A blocked domain never enters the queue.
	type turn struct {
		stage lifecycleStageError
		slot  int
		batch maintenanceBatch
		timer observability.RetentionTimer
	}
	var failures []error
	var queue []*turn
	enqueue := func(index int, domain string, retain maintenanceAction) {
		stage := lifecycleStageError{phase: "retention", domain: domain, index: index}
		if blocked[domain] {
			stage.err = ErrInvariant
			failures = append(failures, stage)
			return
		}
		queue = append(queue, &turn{stage: stage, slot: len(failures), batch: newMaintenanceBatch(domain, retain, true)})
		failures = append(failures, nil)
	}
	drain := func() {
		for len(queue) != 0 {
			pending := queue[:0]
			for _, t := range queue {
				pollRecovery()
				finishBatch := t.timer.Begin(ctx, t.stage.domain)
				batchCtx := observability.RetentionWriterContext(ctx, t.stage.domain)
				more, err := t.batch.nextRetention(batchCtx, decisionNow, coordinator.database)
				finishBatch(t.batch.sample, more, err)
				if more {
					pending = append(pending, t)
					continue
				}
				if err != nil {
					t.stage.err = err
					failures[t.slot] = t.stage
				}
			}
			queue = pending
		}
	}
	// Complete the two prerequisites and hold maintenance in order. Then
	// rotate through the independent domains one committed batch at a time.
	// Ledger compaction runs last, after all source and receipt owners.
	for index, stage := range coordinator.retention.ordered() {
		if stage.domain == "ledger" {
			drain()
		}
		enqueue(index, stage.domain, stage.adapter.Retain)
		if index < 2 {
			drain()
		}
		if index == 1 {
			enqueue(-1, "legal_holds", coordinator.retainEndedHolds)
			drain()
		}
	}
	drain()
	return errors.Join(failures...)
}

type maintenanceAction func(context.Context, int64, int, time.Time) (WorkResult, error)

// Keep sizing local to a single domain and decision time. The next pass
// starts at full size even if this one encountered a slow write.
type maintenanceBatch struct {
	run             maintenanceAction
	limit, ceiling  int
	adapt, retried  bool
	ledgerRetention bool
	limitedGrowth   int
	sample          observability.RetentionBatch
}

func newMaintenanceBatch(domain string, run maintenanceAction, retention bool) maintenanceBatch {
	// These adapters commit an entire batch in one transaction. Receipt
	// recovery shares the same owner, but fishing settlement and donation
	// expiry have different recovery paths.
	adapt := false
	switch domain {
	case "idempotency", "ledger":
		adapt = true
	case "request_logs", "observability", "fishing", "donations", "charity", "lake_notes":
		adapt = retention
	}
	return maintenanceBatch{
		run: run, limit: WorkerBatchLimit, ceiling: WorkerBatchLimit,
		adapt: adapt, ledgerRetention: retention && domain == "ledger",
	}
}

func drainMaintenanceBatches(ctx context.Context, decisionNow int64, domain string, run maintenanceAction) error {
	batch := newMaintenanceBatch(domain, run, false)
	for {
		more, err := batch.next(ctx, decisionNow)
		if !more {
			return err
		}
	}
}

func (batch *maintenanceBatch) nextRetention(ctx context.Context, decisionNow int64, writer *sql.DB) (bool, error) {
	if !batch.adapt {
		return batch.next(ctx, decisionNow)
	}
	// A new waiter on the single writer means cleanup is competing
	// with other work. Shorten the next transaction.
	before := writer.Stats().WaitCount
	more, err := batch.next(ctx, decisionNow)
	if !more {
		return false, err
	}
	proposed := batch.limit
	if writer.Stats().WaitCount == before {
		if batch.limitedGrowth > 0 {
			batch.limitedGrowth--
			batch.limit = min(batch.limit, 40)
			batch.sample.GrowthCap = batch.limit < proposed
		}
		return true, nil
	}
	batch.limit = min(batch.limit, WorkerBatchLimit/4)
	batch.sample.WaitCap = batch.limit < proposed
	if !batch.ledgerRetention {
		return true, nil
	}
	// Ledger runs last with no intervening domain. Give foreground work
	// a turn after releasing the writer and avoid jumping back to 100
	// items between closely spaced requests. Budget retries stay immediate.
	batch.limitedGrowth = 5
	if batch.retried {
		return true, nil
	}
	select {
	case <-ctx.Done():
		return false, ctx.Err()
	case <-time.After(time.Millisecond):
		return true, nil
	}
}

// next releases the transaction before another domain takes its turn. The
// adapter resumes from committed state, including after a rolled-back query.
func (batch *maintenanceBatch) next(ctx context.Context, decisionNow int64) (bool, error) {
	batch.sample = observability.RetentionBatch{}
	if err := ctx.Err(); err != nil {
		return false, err
	}
	deadline := time.Now().Add(WorkerBudget)
	batchCtx, cancel := context.WithDeadline(ctx, deadline)
	batch.sample.Limit = batch.limit
	result, err := batch.run(batchCtx, decisionNow, batch.limit, deadline)
	childErr := batchCtx.Err()
	expired := !time.Now().Before(deadline)
	cancel()
	if parentErr := ctx.Err(); parentErr != nil {
		return false, parentErr
	}
	missedBudget := expired && batchMissedDeadline(result, err, childErr)
	if err != nil && !missedBudget {
		return false, err
	}
	if result.Processed < 0 || result.Processed > batch.limit {
		return false, ErrInvariant
	}
	if missedBudget {
		batch.sample.BudgetMiss = true
		if batch.retried {
			return false, fmt.Errorf("two consecutive maintenance batches exhausted their time budget: %w", context.DeadlineExceeded)
		}
		if batch.adapt {
			// Retry a single unit, then grow below the failed batch size.
			batch.ceiling = max(1, batch.limit/2)
			batch.limit = 1
			batch.sample.BudgetCut = batch.limit < batch.sample.Limit
		}
		batch.retried = true
		return true, nil
	}
	if result.More && result.Processed == 0 {
		return false, ErrInvariant
	}
	batch.sample.Accepted = true
	batch.sample.Processed = result.Processed
	if batch.ledgerRetention {
		batch.sample.LedgerWork = result.LedgerWork
	}
	batch.limit = min(batch.ceiling, batch.limit*2)
	batch.retried = false
	return result.More, nil
}

func batchMissedDeadline(result WorkResult, err, childErr error) bool {
	if err == nil {
		return result.More && result.Processed == 0
	}
	// A joined error may also report a domain or storage failure. Only a
	// single timeout, or a transaction closed by the expired child, is safe.
	for errors.Unwrap(err) != nil {
		err = errors.Unwrap(err)
	}
	return err == context.DeadlineExceeded || (err == sql.ErrTxDone && childErr == context.DeadlineExceeded)
}
