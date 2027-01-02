package lifecycle

import (
	"context"
	"errors"
	"slices"
	"testing"
	"testing/synctest"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/worker"
)

func TestRetentionSharesTurnsAndKeepsLedgerLast(t *testing.T) {
	f := newLifecycleTestFixture(t, 100)
	admin := seedLifecycleUser(t, f.store.DB(), "retention-admin", true, 100)
	root, hold := maintenanceObjectID("R", 'A'), legalHoldID("R", 'A')
	seedMaintenanceHoldRoot(t, f.store.DB(), admin, root, 100)
	config := configureMaintenanceLegalHolds(f.config, hold)
	var order []string
	var recoveries []int64
	now := int64(100)
	config.Now = func() time.Time { return time.Unix(now, 0) }
	config.Recovery.Idempotency = testRecoveryAdapter{run: func(_ context.Context, at int64, _ int, _ time.Time) (WorkResult, error) {
		recoveries = append(recoveries, at)
		want := "active"
		if at >= 160 {
			want = "expired"
		}
		var state string
		if err := f.store.ReadDB().QueryRow("SELECT state FROM legal_holds WHERE id=?", hold).Scan(&state); err != nil || state != want {
			t.Fatalf("hold before recovery at %d: %s, %v", at, state, err)
		}
		return WorkResult{}, nil
	}}
	adapter := func(name string, batches int) testRetentionAdapter {
		return testRetentionAdapter{run: func(_ context.Context, at int64, limit int, _ time.Time) (WorkResult, error) {
			if at != 100 || limit != WorkerBatchLimit || batches <= 0 {
				t.Fatalf("%s at %d, limit %d, remaining %d", name, at, limit, batches)
			}
			order = append(order, name)
			batches--
			// Advance the wall clock without sleeping. Ordinary recovery
			// becomes due in the middle of the source and ledger backlogs.
			if name == "lake" || name == "ledger" {
				now += 15
			}
			return WorkResult{Processed: limit, More: batches > 0}, nil
		}}
	}
	config.Retention.PersonalAutomation = adapter("personal", 2)
	config.Retention.Continuity = adapter("continuity", 2)
	config.Retention.RequestLogs = adapter("logs", 2)
	config.Retention.Fishing = adapter("fish", 3)
	config.Retention.Idempotency = adapter("receipts", 2)
	config.Retention.LakeNotes = adapter("lake", 3)
	config.Retention.Gacha = adapter("gacha", 1)
	config.Retention.Ledger = adapter("ledger", 2)
	co := mustNewLifecycleCoordinator(t, config)
	if _, err := co.CreateLegalHold(t.Context(), LegalHoldCreate{
		AdminID: admin, ObjectKind: HeldMaintenanceEvent, ObjectRef: root, Basis: "retention test",
		ExpiresAt: 160, Confirmation: true, IdempotencyKey: legalHoldKey("retention"), DecisionNow: now,
	}); err != nil {
		t.Fatal(err)
	}
	if err := co.RunDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	want := []string{
		"personal", "personal", "continuity", "continuity",
		"logs", "fish", "receipts", "lake", "gacha",
		"logs", "fish", "receipts", "lake", "fish", "lake",
		"ledger", "ledger",
	}
	if !slices.Equal(order, want) || !slices.Equal(recoveries, []int64{100, 130, 160}) {
		t.Fatalf("order %v, recoveries %v", order, recoveries)
	}
	assertLifecycleWorkerState(t, f, lifecycleRecoveryWorkerKey, 0, 190, "")
	assertLifecycleWorkerState(t, f, lifecycleRetentionWorkerKey, 0, 100+21600, "")
}

func TestRetentionHonorsRecoveryFailureWhileCatchingUp(t *testing.T) {
	f := newLifecycleTestFixture(t, 100)
	config := f.config
	now := int64(100)
	config.Now = func() time.Time { return time.Unix(now, 0) }
	var attempts []int64
	config.Recovery.Idempotency = testRecoveryAdapter{run: func(_ context.Context, at int64, _ int, _ time.Time) (WorkResult, error) {
		attempts = append(attempts, at)
		switch at {
		case 100, 100 + 21600:
			return WorkResult{}, nil
		case 130, 160:
			return WorkResult{}, errors.New("database is busy")
		default:
			return WorkResult{}, ErrInvariant
		}
	}}
	var batches int
	config.Retention.LakeNotes = testRetentionAdapter{run: func(context.Context, int64, int, time.Time) (WorkResult, error) {
		batches++
		if batches <= 5 {
			now += 30
		}
		return WorkResult{Processed: 1, More: batches < 5}, nil
	}}
	co := mustNewLifecycleCoordinator(t, config)
	if err := co.RunDue(t.Context()); !errors.Is(err, ErrInvariant) {
		t.Fatalf("unreported recovery stop: %v", err)
	}
	// A new six-hour cleanup may run, but cannot unpause recovery.
	now = 100 + 21600
	if err := co.RunDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(attempts, []int64{100, 130, 160, 220}) || batches != 6 {
		t.Fatalf("recovery attempts %v, batches %d", attempts, batches)
	}
	assertLifecycleWorkerState(t, f, lifecycleRecoveryWorkerKey, 3, maximumUnixSecond, "invariant_violation")
	assertLifecycleWorkerState(t, f, lifecycleRetentionWorkerKey, 0, 100+2*21600, "")
	assertLifecycleWorkerAlerts(t, f, 1, 1, 0)

	// An explicit maintenance call still runs both phases immediately.
	forced := now
	if err := co.RunMaintenance(t.Context()); err != nil {
		t.Fatal(err)
	}
	if len(attempts) != 5 || attempts[4] != forced || batches != 7 {
		t.Fatalf("forced recovery attempts %v, batches %d", attempts, batches)
	}
	assertLifecycleWorkerAlerts(t, f, 1, 0, 1)
}

func TestRetentionCanceledBetweenTurns(t *testing.T) {
	f := newLifecycleTestFixture(t, 100)
	config := f.config
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	now := int64(100)
	config.Now = func() time.Time { return time.Unix(now, 0) }
	calls := 0
	config.Recovery.Idempotency = testRecoveryAdapter{run: func(context.Context, int64, int, time.Time) (WorkResult, error) {
		calls++
		return WorkResult{}, nil
	}}
	config.Retention.LakeNotes = testRetentionAdapter{run: func(context.Context, int64, int, time.Time) (WorkResult, error) {
		now += 30
		cancel()
		return WorkResult{Processed: 1, More: true}, nil
	}}
	config.Retention.Ledger = testRetentionAdapter{run: func(context.Context, int64, int, time.Time) (WorkResult, error) {
		t.Fatal("started ledger after cancellation")
		return WorkResult{}, nil
	}}
	co := mustNewLifecycleCoordinator(t, config)
	if err := co.RunDue(ctx); !errors.Is(err, context.Canceled) || calls != 1 {
		t.Fatalf("recovery calls %d, error %v", calls, err)
	}
	cp, err := worker.Load(t.Context(), f.store.ReadDB(), lifecycleRetentionWorkerKey)
	if err != nil || cp.LastSuccessAt != nil || cp.AttemptCount != 0 || cp.NextAttemptAt != 0 {
		t.Fatalf("unfinished retention was checkpointed: %+v, %v", cp, err)
	}
}

func TestMaintenanceSlowAtomicBatchesKeepTheirOwnLimit(t *testing.T) {
	for _, domain := range []string{"idempotency", "lake_notes", "fishing", "ledger", "request_logs", "observability", "donations", "charity"} {
		t.Run(domain, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var limits []int
				run := func(ctx context.Context, _ int64, limit int, _ time.Time) (WorkResult, error) {
					limits = append(limits, limit)
					if len(limits) == 1 {
						<-ctx.Done()
						return WorkResult{}, ctx.Err()
					}
					return WorkResult{Processed: 1, More: len(limits) == 2}, nil
				}
				slow := newMaintenanceBatch(domain, run, true)
				for i := 0; i < 3; i++ {
					if more, err := slow.next(t.Context(), 123); err != nil || more != (i < 2) {
						t.Fatalf("turn %d: more=%t err=%v", i, more, err)
					}
					s := slow.sample
					if s.Limit != limits[i] || s.BudgetMiss != (i == 0) || s.BudgetCut != (i == 0) ||
						s.Accepted != (i > 0) || s.Processed != min(i, 1) {
						t.Fatalf("turn %d: %+v", i, s)
					}
				}
				if !slices.Equal(limits, []int{100, 1, 2}) {
					t.Fatal(limits)
				}
				if domain == "idempotency" {
					limits = nil
					if err := drainMaintenanceBatches(t.Context(), 123, domain, run); err != nil || !slices.Equal(limits, []int{100, 1, 2}) {
						t.Fatal(limits, err)
					}
				}
			})
		})
	}
}
