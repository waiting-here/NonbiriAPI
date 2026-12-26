package lifecycle

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/worker"
)

func recoveryAdaptersWithRecorder(record func(string)) RecoveryAdapters {
	makeAdapter := func(name string) RecoveryAdapter {
		return testRecoveryAdapter{name: name, run: func(_ context.Context, _ int64, limit int, deadline time.Time) (WorkResult, error) {
			if limit != WorkerBatchLimit || deadline.IsZero() {
				return WorkResult{}, ErrInvariant
			}
			record("recovery:" + name)
			return WorkResult{}, nil
		}}
	}
	return RecoveryAdapters{
		PersonalAutomation: makeAdapter("personal_automation"),
		FatFish:            makeAdapter("fat_fish"),
		CharityRouting:     makeAdapter("charity_routing"),
		Governance:         makeAdapter("governance"),
		Idempotency:        makeAdapter("idempotency"), Discovery: makeAdapter("discovery"), Claims: makeAdapter("claims"),
		Thursday: makeAdapter("thursday"), Reports: makeAdapter("reports"), Fishing: makeAdapter("fishing"),
		LinkLink: makeAdapter("linklink"), RPS: makeAdapter("rps"), Donations: makeAdapter("donations"), Secrets: makeAdapter("secrets"),
		Bidding: makeAdapter("bidding"), Likes: makeAdapter("likes"), SteadyCatch: makeAdapter("steadycatch"), BlueWhale: makeAdapter("bluewhale"), Gwent: makeAdapter("gwent"), Blackjack: makeAdapter("blackjack"),
	}
}

func retentionAdaptersWithRecorder(record func(string)) RetentionAdapters {
	makeAdapter := func(name string) RetentionAdapter {
		return testRetentionAdapter{name: name, run: func(_ context.Context, _ int64, limit int, deadline time.Time) (WorkResult, error) {
			if limit != WorkerBatchLimit || deadline.IsZero() {
				return WorkResult{}, ErrInvariant
			}
			record("retention:" + name)
			return WorkResult{}, nil
		}}
	}
	return RetentionAdapters{
		Ledger:             makeAdapter("ledger"),
		PersonalAutomation: makeAdapter("personal_automation"),
		FatFish:            makeAdapter("fat_fish"),
		RequestAdaptation:  makeAdapter("request_adaptation"),
		Continuity:         makeAdapter("continuity"),
		CharityRouting:     makeAdapter("charity_routing"),
		Inactivity:         makeAdapter("inactivity"),
		ImageActivity:      makeAdapter("image_activity"),
		LakeNotes:          makeAdapter("lake_notes"),
		Gacha:              makeAdapter("gacha"),
		Sessions:           makeAdapter("sessions"), RequestLogs: makeAdapter("request_logs"), Audits: makeAdapter("audits"),
		Observability: makeAdapter("observability"), RiskAudit: makeAdapter("risk_audit"),
		Issues: makeAdapter("issues"), Fishing: makeAdapter("fishing"), LinkLink: makeAdapter("linklink"),
		RPS: makeAdapter("rps"), Reports: makeAdapter("reports"), Donations: makeAdapter("donations"),
		Bidding: makeAdapter("bidding"), Likes: makeAdapter("likes"), SteadyCatch: makeAdapter("steadycatch"), BlueWhale: makeAdapter("bluewhale"), Gwent: makeAdapter("gwent"), Blackjack: makeAdapter("blackjack"),
		Charity: makeAdapter("charity"), Idempotency: makeAdapter("idempotency"), Secrets: makeAdapter("secrets"),
	}
}

func TestRetentionWritesAreAttributedToTheirDomain(t *testing.T) {
	f := newLifecycleTestFixture(t, 100)
	config := f.config
	config.Retention = retentionAdaptersWithRecorder(func(string) {})
	write := func(ctx context.Context, _ int64, _ int, _ time.Time) (WorkResult, error) {
		tx, err := f.store.DB().BeginTx(ctx, nil)
		if err != nil {
			return WorkResult{}, err
		}
		return WorkResult{}, tx.Commit()
	}
	config.Retention.Ledger = testRetentionAdapter{name: "ledger", run: write}
	config.Retention.RequestLogs = testRetentionAdapter{name: "request_logs", run: write}
	p := observability.NewPerformance()
	f.store.SetConnectionObserver(p)
	defer f.store.SetConnectionObserver(nil)
	c := mustNewLifecycleCoordinator(t, config)
	if err := c.runRetention(t.Context(), 100, nil, func() {}); err != nil {
		t.Fatal(err)
	}
	var labels []string
	for _, row := range p.Drain() {
		if strings.HasPrefix(row.Route, "occupancy.transaction.retention.") && row.Completed == 1 {
			labels = append(labels, row.Route)
		}
	}
	slices.Sort(labels)
	if !slices.Equal(labels, []string{"occupancy.transaction.retention.ledger", "occupancy.transaction.retention.request_logs"}) {
		t.Fatal(labels)
	}
}

func TestRetentionCountsAcceptedWorkAfterEachTurn(t *testing.T) {
	f := newLifecycleTestFixture(t, 100)
	config := f.config
	config.Retention = retentionAdaptersWithRecorder(func(string) {})
	turns := []WorkResult{
		{Processed: 73, More: true, LedgerWork: observability.LedgerDue},
		{Processed: 12, More: true, LedgerWork: observability.LedgerRecheck},
		{Processed: 2, LedgerWork: observability.TerminalRequestScan},
	}
	config.Retention.Ledger = testRetentionAdapter{name: "ledger", run: func(context.Context, int64, int, time.Time) (WorkResult, error) {
		result := turns[0]
		turns = turns[1:]
		return result, nil
	}}
	config.Retention.RequestLogs = testRetentionAdapter{name: "request_logs", run: func(_ context.Context, _ int64, limit int, _ time.Time) (WorkResult, error) {
		return WorkResult{Processed: limit + 1, More: true}, nil
	}}
	p := observability.NewPerformance()
	c := mustNewLifecycleCoordinator(t, config)
	if err := c.runRetention(p.Context(t.Context()), 100, nil, func() {}); !errors.Is(err, ErrInvariant) {
		t.Fatal(err)
	}
	want := map[string]observability.RetentionPerformance{
		"operation.lifecycle_retention.ledger":       {Batches: 3, LimitSum: 300, Accepted: 3, Processed: 87, Due: 73, Rechecked: 12, Scanned: 2},
		"operation.lifecycle_retention.request_logs": {Batches: 1, LimitSum: 100},
	}
	for _, row := range p.Drain() {
		if expected, ok := want[row.Route]; ok {
			if row.Completed != 1 || row.Retention == nil || *row.Retention != expected {
				t.Fatalf("%s: got %+v, want %+v", row.Route, row.Retention, expected)
			}
			delete(want, row.Route)
		} else if row.Retention != nil && !strings.HasPrefix(row.Route, "operation.lifecycle_retention.") {
			t.Fatalf("unexpected batch attribution %+v", row)
		}
	}
	if len(want) > 0 {
		t.Fatal("missing summaries", want)
	}
}

func TestMaintenanceRunsFrozenRecoveryThenRetentionOrder(t *testing.T) {
	fixture := newLifecycleTestFixture(t, 100)
	var calls []string
	config := fixture.config
	config.Recovery = recoveryAdaptersWithRecorder(func(value string) { calls = append(calls, value) })
	config.Retention = retentionAdaptersWithRecorder(func(value string) { calls = append(calls, value) })
	coordinator := mustNewLifecycleCoordinator(t, config)
	if err := coordinator.RunMaintenance(context.Background()); err != nil {
		t.Fatalf("RunMaintenance: %v", err)
	}
	want := []string{
		"recovery:personal_automation", "recovery:idempotency", "recovery:discovery", "recovery:claims", "recovery:thursday", "recovery:reports",
		"recovery:fishing", "recovery:linklink", "recovery:rps", "recovery:bidding", "recovery:likes", "recovery:steadycatch", "recovery:bluewhale", "recovery:gwent", "recovery:blackjack", "recovery:donations", "recovery:fat_fish", "recovery:secrets",
		"recovery:governance", "recovery:charity_routing",
		"retention:personal_automation", "retention:continuity", "retention:sessions", "retention:request_logs", "retention:audits", "retention:observability", "retention:risk_audit", "retention:issues", "retention:fishing",
		"retention:linklink", "retention:rps", "retention:bidding", "retention:likes", "retention:steadycatch", "retention:bluewhale", "retention:gwent", "retention:blackjack", "retention:reports", "retention:fat_fish", "retention:donations", "retention:charity",
		"retention:idempotency", "retention:secrets", "retention:inactivity", "retention:image_activity", "retention:lake_notes", "retention:gacha", "retention:charity_routing", "retention:request_adaptation", "retention:ledger",
	}
	if !reflect.DeepEqual(calls, want) {
		t.Fatalf("maintenance order = %v, want %v", calls, want)
	}
}

func TestRecoveryContinuesAfterDomainFailureAndRejectsNonprogress(t *testing.T) {
	fixture := newLifecycleTestFixture(t, 100)
	var later atomic.Bool
	config := fixture.config
	config.Recovery.Idempotency = testRecoveryAdapter{run: func(context.Context, int64, int, time.Time) (WorkResult, error) {
		return WorkResult{More: true}, nil
	}}
	config.Recovery.Discovery = testRecoveryAdapter{run: func(context.Context, int64, int, time.Time) (WorkResult, error) {
		later.Store(true)
		return WorkResult{}, errors.New("later failure")
	}}
	coordinator := mustNewLifecycleCoordinator(t, config)
	err := coordinator.RecoverBeforeListener(context.Background())
	if !errors.Is(err, ErrInvariant) || !later.Load() || err == nil || !strings.Contains(err.Error(), "later failure") {
		t.Fatalf("RecoverBeforeListener error=%v later=%v", err, later.Load())
	}
}

func TestConcurrentDueTriggerAndMaintenanceShareOneCoveringPass(t *testing.T) {
	fixture := newLifecycleTestFixture(t, 100)
	entered := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	var recoveryCalls atomic.Int64
	var retentionCalls atomic.Int64
	blocking := testRecoveryAdapter{run: func(ctx context.Context, _ int64, _ int, _ time.Time) (WorkResult, error) {
		call := recoveryCalls.Add(1)
		if call == 1 {
			once.Do(func() { close(entered) })
			select {
			case <-release:
			case <-ctx.Done():
				return WorkResult{}, ctx.Err()
			}
		}
		return WorkResult{}, nil
	}}
	config := fixture.config
	config.Recovery.Idempotency = blocking
	config.Retention.Sessions = testRetentionAdapter{run: func(context.Context, int64, int, time.Time) (WorkResult, error) {
		retentionCalls.Add(1)
		return WorkResult{}, nil
	}}
	coordinator := mustNewLifecycleCoordinator(t, config)
	result := make(chan error, 1)
	go func() { result <- coordinator.RunDue(context.Background()) }()
	<-entered
	// Capture the second caller's arrival while the first pass is blocked.
	// Starting a goroutine alone does not prove that it observed this generation
	// before release; a later arrival correctly starts a separate maintenance pass.
	coordinator.runMu.Lock()
	observedGeneration := coordinator.runGeneration
	coordinator.runMu.Unlock()
	maintenanceResult := make(chan error, 1)
	go func() {
		maintenanceResult <- coordinator.runObservedSchedule(context.Background(), true, observedGeneration)
	}()
	close(release)
	if err := <-result; err != nil {
		t.Fatalf("RunDue: %v", err)
	}
	if err := <-maintenanceResult; err != nil {
		t.Fatalf("merged RunMaintenance: %v", err)
	}
	if recoveryCalls.Load() != 1 {
		t.Fatalf("recovery calls = %d, want 1", recoveryCalls.Load())
	}
	if retentionCalls.Load() != 1 {
		t.Fatalf("retention calls = %d, want 1", retentionCalls.Load())
	}
	if err := coordinator.RunMaintenance(context.Background()); err != nil {
		t.Fatalf("later RunMaintenance: %v", err)
	}
	if recoveryCalls.Load() != 2 || retentionCalls.Load() != 2 {
		t.Fatalf("later arrival calls recovery=%d retention=%d, want two each", recoveryCalls.Load(), retentionCalls.Load())
	}
}

func TestMaintenanceSuccessSchedulesBothWorkers(t *testing.T) {
	fixture := newLifecycleTestFixture(t, 100)
	var recoveryCalls atomic.Int64
	var retentionCalls atomic.Int64
	config := fixture.config
	config.Recovery.Idempotency = testRecoveryAdapter{run: func(context.Context, int64, int, time.Time) (WorkResult, error) {
		recoveryCalls.Add(1)
		return WorkResult{}, nil
	}}
	config.Retention.Sessions = testRetentionAdapter{run: func(context.Context, int64, int, time.Time) (WorkResult, error) {
		retentionCalls.Add(1)
		return WorkResult{}, nil
	}}
	coordinator := mustNewLifecycleCoordinator(t, config)
	if err := coordinator.RunDue(context.Background()); err != nil {
		t.Fatalf("first RunDue: %v", err)
	}
	if err := coordinator.RunDue(context.Background()); err != nil {
		t.Fatalf("second RunDue: %v", err)
	}
	if recoveryCalls.Load() != 1 || retentionCalls.Load() != 1 {
		t.Fatalf("calls recovery=%d retention=%d, want one each", recoveryCalls.Load(), retentionCalls.Load())
	}
	for _, testCase := range []struct {
		workerKey string
		interval  time.Duration
	}{
		{workerKey: lifecycleRecoveryWorkerKey, interval: WorkerSweepInterval},
		{workerKey: lifecycleRetentionWorkerKey, interval: MaintenanceInterval},
	} {
		var attempt, next int64
		var lastError string
		if err := fixture.store.DB().QueryRow(`
SELECT attempt_count,next_attempt_at,last_error_class
FROM worker_checkpoints WHERE worker_key=?`, testCase.workerKey).Scan(&attempt, &next, &lastError); err != nil {
			t.Fatalf("read %s checkpoint: %v", testCase.workerKey, err)
		}
		if attempt != 0 || next != 100+int64(testCase.interval/time.Second) || lastError != "" {
			t.Fatalf("%s checkpoint attempt=%d next=%d error=%q", testCase.workerKey, attempt, next, lastError)
		}
	}
	var alerts int
	if err := fixture.store.DB().QueryRow(`
SELECT COUNT(*) FROM admin_alerts WHERE kind='worker_checkpoint_failed'`).Scan(&alerts); err != nil {
		t.Fatalf("count worker alerts: %v", err)
	}
	if alerts != 0 {
		t.Fatalf("worker alerts = %d, want 0", alerts)
	}
}

func TestMaintenanceFailureBackoffDeduplicatesAndResolvesAlert(t *testing.T) {
	fixture := newLifecycleTestFixture(t, 100)
	var clock atomic.Int64
	clock.Store(100)
	var fail atomic.Bool
	fail.Store(true)
	var recoveryCalls atomic.Int64
	config := fixture.config
	config.Now = func() time.Time { return time.Unix(clock.Load(), 0) }
	config.Recovery.Idempotency = testRecoveryAdapter{run: func(context.Context, int64, int, time.Time) (WorkResult, error) {
		recoveryCalls.Add(1)
		if fail.Load() {
			return WorkResult{}, errors.New("database is busy")
		}
		return WorkResult{}, nil
	}}
	coordinator := mustNewLifecycleCoordinator(t, config)
	if err := coordinator.RunDue(context.Background()); err == nil {
		t.Fatal("first RunDue unexpectedly succeeded")
	}
	assertLifecycleWorkerState(t, fixture, lifecycleRecoveryWorkerKey, 1, 130, "db_busy")
	assertLifecycleWorkerAlerts(t, fixture, 1, 1, 0)
	var lastSuccess sql.NullInt64
	var alertContext string
	if err := fixture.store.DB().QueryRow(`SELECT last_success_at FROM worker_checkpoints WHERE worker_key=?`, lifecycleRecoveryWorkerKey).Scan(&lastSuccess); err != nil || lastSuccess.Valid {
		t.Fatalf("failed pass marked success: %+v %v", lastSuccess, err)
	}
	if err := fixture.store.DB().QueryRow(`SELECT context_json FROM admin_alerts WHERE kind='worker_checkpoint_failed' AND ref=?`, lifecycleRecoveryWorkerKey).Scan(&alertContext); err != nil {
		t.Fatal(err)
	}
	var event struct {
		Facts []struct {
			Key   string `json:"key"`
			Value string `json:"value"`
		} `json:"occurred_facts"`
	}
	if err := json.Unmarshal([]byte(alertContext), &event); err != nil {
		t.Fatal(err)
	}
	facts := make(map[string]string, len(event.Facts))
	for _, fact := range event.Facts {
		facts[fact.Key] = fact.Value
	}
	if facts["worker_module"] != "account_lifecycle" || facts["worker_stage"] != "recovery" || facts["worker_domain"] != "idempotency" || facts["safe_error_code"] != "db_busy" || strings.Contains(alertContext, "database is busy") {
		t.Fatalf("worker alert lost stage or exposed raw error: %v", facts)
	}

	clock.Store(129)
	if err := coordinator.RunDue(context.Background()); err != nil {
		t.Fatalf("RunDue before retry: %v", err)
	}
	if recoveryCalls.Load() != 1 {
		t.Fatalf("recovery calls before due = %d, want 1", recoveryCalls.Load())
	}

	clock.Store(130)
	if err := coordinator.RunDue(context.Background()); err == nil {
		t.Fatal("second due RunDue unexpectedly succeeded")
	}
	assertLifecycleWorkerState(t, fixture, lifecycleRecoveryWorkerKey, 2, 190, "db_busy")
	assertLifecycleWorkerAlerts(t, fixture, 1, 1, 0)

	fail.Store(false)
	clock.Store(190)
	if err := coordinator.RunDue(context.Background()); err != nil {
		t.Fatalf("successful retry RunDue: %v", err)
	}
	assertLifecycleWorkerState(t, fixture, lifecycleRecoveryWorkerKey, 0,
		190+int64(WorkerSweepInterval/time.Second), "")
	assertLifecycleWorkerAlerts(t, fixture, 1, 0, 1)
	var resolution string
	if err := fixture.store.DB().QueryRow(`SELECT last_success_at FROM worker_checkpoints WHERE worker_key=?`, lifecycleRecoveryWorkerKey).Scan(&lastSuccess); err != nil || !lastSuccess.Valid || lastSuccess.Int64 != 190 {
		t.Fatalf("successful pass did not record success: %+v %v", lastSuccess, err)
	}
	if err := fixture.store.DB().QueryRow(`SELECT resolution_kind FROM admin_alerts WHERE kind='worker_checkpoint_failed' AND ref=?`, lifecycleRecoveryWorkerKey).Scan(&resolution); err != nil || resolution != "worker_recovered" {
		t.Fatalf("worker resolution=%q err=%v", resolution, err)
	}
	if recoveryCalls.Load() != 3 {
		t.Fatalf("recovery calls = %d, want 3", recoveryCalls.Load())
	}
	fail.Store(true)
	clock.Store(190 + int64(WorkerSweepInterval/time.Second))
	if err := coordinator.RunDue(context.Background()); err == nil {
		t.Fatal("later failed pass unexpectedly succeeded")
	}
	if err := fixture.store.DB().QueryRow(`SELECT last_success_at FROM worker_checkpoints WHERE worker_key=?`, lifecycleRecoveryWorkerKey).Scan(&lastSuccess); err != nil || !lastSuccess.Valid || lastSuccess.Int64 != 190 {
		t.Fatalf("later failure overwrote last success: %+v %v", lastSuccess, err)
	}
}

func assertLifecycleWorkerState(t *testing.T, fixture *lifecycleTestFixture, workerKey string,
	wantAttempt, wantNext int64, wantError string) {
	t.Helper()
	var attempt, next int64
	var lastError string
	if err := fixture.store.DB().QueryRow(`
SELECT attempt_count,next_attempt_at,last_error_class
FROM worker_checkpoints WHERE worker_key=?`, workerKey).Scan(&attempt, &next, &lastError); err != nil {
		t.Fatalf("read %s checkpoint: %v", workerKey, err)
	}
	if attempt != wantAttempt || next != wantNext || lastError != wantError {
		t.Fatalf("%s checkpoint attempt=%d next=%d error=%q, want %d/%d/%q",
			workerKey, attempt, next, lastError, wantAttempt, wantNext, wantError)
	}
}

func assertLifecycleWorkerAlerts(t *testing.T, fixture *lifecycleTestFixture, wantTotal, wantOpen, wantResolved int) {
	t.Helper()
	var total, open, resolved int
	if err := fixture.store.DB().QueryRow(`
SELECT COUNT(*),
 COALESCE(SUM(CASE WHEN resolved=0 THEN 1 ELSE 0 END),0),
 COALESCE(SUM(CASE WHEN resolved=1 THEN 1 ELSE 0 END),0)
FROM admin_alerts WHERE kind='worker_checkpoint_failed' AND ref=?`, lifecycleRecoveryWorkerKey).Scan(
		&total, &open, &resolved); err != nil {
		t.Fatalf("read worker alerts: %v", err)
	}
	if total != wantTotal || open != wantOpen || resolved != wantResolved {
		t.Fatalf("worker alerts total/open/resolved=%d/%d/%d, want %d/%d/%d",
			total, open, resolved, wantTotal, wantOpen, wantResolved)
	}
}

func TestRetentionIsolatesStalledDomainAcrossRestartAndKeepsCurrentFailures(t *testing.T) {
	f := newLifecycleTestFixture(t, 100)
	now := int64(100)
	config := f.config
	config.Now = func() time.Time { return time.Unix(now, 0) }
	var logs, stalled, later int
	config.Retention.RequestLogs = testRetentionAdapter{run: func(context.Context, int64, int, time.Time) (WorkResult, error) {
		logs++
		if logs == 1 {
			return WorkResult{}, fmt.Errorf("private detail: %w", context.DeadlineExceeded)
		}
		return WorkResult{}, nil
	}}
	config.Retention.Bidding = testRetentionAdapter{run: func(context.Context, int64, int, time.Time) (WorkResult, error) {
		stalled++
		return WorkResult{More: stalled == 1}, nil
	}}
	config.Retention.Ledger = testRetentionAdapter{run: func(context.Context, int64, int, time.Time) (WorkResult, error) {
		later++
		return WorkResult{}, nil
	}}
	ctx := t.Context()
	first := mustNewLifecycleCoordinator(t, config)
	if err := first.RunDue(ctx); !errors.Is(err, ErrInvariant) || FailureDomain(err) != "bidding" {
		t.Fatalf("misattributed failure: %v", err)
	}
	var event string
	if err := f.store.DB().QueryRow("SELECT context_json FROM admin_alerts WHERE ref=?", worker.RetentionKey).Scan(&event); err != nil ||
		!strings.Contains(event, `"worker_domain","value":"bidding"`) || !strings.Contains(event, "request_logs / deadline_exceeded") || strings.Contains(event, "private detail") {
		t.Fatalf("failure context %s, %v", event, err)
	}
	assertLifecycleWorkerState(t, f, worker.RetentionKey, 1, 130, "invariant_violation")
	now = 130
	restart := mustNewLifecycleCoordinator(t, config)
	if err := restart.RunDue(ctx); !errors.Is(err, ErrInvariant) || logs != 2 || stalled != 1 || later != 2 {
		t.Fatalf("restart lost isolation: %v calls %d/%d/%d", err, logs, stalled, later)
	}
	c, err := worker.Load(ctx, f.store.ReadDB(), worker.RetentionKey)
	if err != nil || c.LifecycleStatus() != "partially_blocked" || c.LastSuccessAt != nil ||
		c.NextAttemptAt != now+21600 || strings.Contains(c.Cursor, "request_logs") {
		t.Fatalf("partial pass = %+v (%v)", c, err)
	}
	if _, err := f.store.DB().Exec("UPDATE worker_checkpoints SET generation=generation+1,next_attempt_at=0 WHERE worker_key=?", worker.RetentionKey); err != nil {
		t.Fatal(err)
	}
	if err := restart.completeWorker(ctx, c, now, nil); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale outcome overwrote resume: %v", err)
	}
	now++
	if err := restart.RunDue(ctx); err != nil {
		t.Fatal(err)
	}
	c, err = worker.Load(ctx, f.store.ReadDB(), worker.RetentionKey)
	if err != nil || c.LifecycleStatus() != "scheduled" || c.LastSuccessAt == nil || *c.LastSuccessAt != now || c.Cursor != "" || stalled != 2 || later != 3 {
		t.Fatalf("recovered pass %+v, calls %d/%d: %v", c, stalled, later, err)
	}
}

func TestActivityRetentionRunsHealthyPeersAndResolvesOnRetry(t *testing.T) {
	f := newLifecycleTestFixture(t, 100)
	now := int64(100)
	config := f.config
	config.Now = func() time.Time { return time.Unix(now, 0) }
	var fail = true
	var visited []string
	adapter := func(name string) RetentionAdapter {
		return testRetentionAdapter{run: func(context.Context, int64, int, time.Time) (WorkResult, error) {
			visited = append(visited, name)
			if name == "gacha" {
				// The rest of the pass can outlast the first retry delay.
				now += 60
			}
			if name == "image_activity" && fail {
				return WorkResult{}, context.DeadlineExceeded
			}
			return WorkResult{}, nil
		}}
	}
	config.Retention.Inactivity = adapter("inactivity")
	config.Retention.ImageActivity = adapter("image_activity")
	config.Retention.LakeNotes = adapter("lake_notes")
	config.Retention.Gacha = adapter("gacha")
	co := mustNewLifecycleCoordinator(t, config)
	if err := co.RunDue(t.Context()); !errors.Is(err, context.DeadlineExceeded) || FailureDomain(err) != "image_activity" {
		t.Fatalf("failed activity: %v", err)
	}
	want := []string{"inactivity", "image_activity", "lake_notes", "gacha"}
	if !slices.Equal(visited, want) {
		t.Fatalf("first pass visited %v", visited)
	}
	var detail string
	if err := f.store.DB().QueryRow("SELECT context_json FROM admin_alerts WHERE ref=? AND resolved=0", worker.RetentionKey).Scan(&detail); err != nil || !strings.Contains(detail, `"worker_domain","value":"image_activity"`) {
		t.Fatalf("failure detail: %s %v", detail, err)
	}
	assertLifecycleWorkerState(t, f, worker.RetentionKey, 1, 190, "internal_retryable")
	now, fail, visited = 189, false, nil
	if err := co.RunDue(t.Context()); err != nil || len(visited) != 0 {
		t.Fatalf("unexpected early retry %v: %v", visited, err)
	}
	now = 190
	if err := co.RunDue(t.Context()); err != nil || !slices.Equal(visited, want) {
		t.Fatalf("retry visited %v: %v", visited, err)
	}
	var alerts int
	if err := f.store.DB().QueryRow(`SELECT count(*) FROM admin_alerts a
 JOIN worker_checkpoints w ON w.worker_key=a.ref
 WHERE a.ref=? AND a.resolved=1 AND a.resolution_kind='worker_recovered'
 AND a.created_at=160 AND a.resolved_at=250 AND w.last_success_at=a.resolved_at`, worker.RetentionKey).Scan(&alerts); err != nil || alerts != 1 {
		t.Fatalf("alerts with actual failure and recovery times: %d, error: %v", alerts, err)
	}
}

func TestLedgerRetentionAdaptsWithinOnePass(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var limits []int
		committed := 0
		// A limit above three always rolls the entire prefix back.
		err := drainMaintenanceBatches(t.Context(), 123, "ledger", func(ctx context.Context, now int64, limit int, deadline time.Time) (WorkResult, error) {
			limits = append(limits, limit)
			if now != 123 || limit < 1 || len(limits) > 10 {
				t.Fatalf("now=%d, limits=%v", now, limits)
			}
			if limit > 3 {
				<-ctx.Done()
				return WorkResult{}, ctx.Err()
			}
			committed += limit
			return WorkResult{Processed: limit, More: committed < 8}, nil
		})
		if err != nil || !slices.Equal(limits, []int{100, 1, 2, 4, 1, 2, 2}) || committed != 8 {
			t.Fatal(limits, committed, err)
		}

		// The next pass starts at full size. If even one operation cannot
		// fit, preserve the normal timeout and worker backoff.
		limits = nil
		err = drainMaintenanceBatches(t.Context(), 124, "ledger", func(ctx context.Context, _ int64, limit int, _ time.Time) (WorkResult, error) {
			limits = append(limits, limit)
			<-ctx.Done()
			return WorkResult{}, sql.ErrTxDone
		})
		if !errors.Is(err, context.DeadlineExceeded) || !slices.Equal(limits, []int{100, 1}) {
			t.Fatal(limits, err)
		}
	})
}

func TestRetentionSharesWriterAndRegrowsOnQuietBatches(t *testing.T) {
	for _, tt := range []struct {
		name, domain string
		busy, want   []int
		elapsed      time.Duration
		cancel       bool
	}{
		{"other domain", "idempotency", []int{1}, []int{100, 25, 50, 100}, 0, false},
		{"uncontended", "ledger", nil, []int{100, 100, 100}, 0, false},
		{"one waiter", "ledger", []int{1}, []int{100, 25, 40, 40, 40, 40, 40, 80, 100}, time.Millisecond, false},
		{"renewed contention", "ledger", []int{1, 4}, []int{100, 25, 40, 40, 25, 40, 40, 40, 40, 40, 80, 100}, 2 * time.Millisecond, false},
		{"last batch", "ledger", []int{1}, []int{100}, 0, false},
		{"canceled between batches", "ledger", []int{1}, []int{100}, time.Millisecond / 2, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				pool, err := sql.Open("sqlite", ":memory:")
				if err != nil {
					t.Fatal(err)
				}
				defer pool.Close()
				pool.SetMaxOpenConns(1)
				ctx := t.Context()
				if tt.cancel {
					var cancel context.CancelFunc
					ctx, cancel = context.WithTimeout(ctx, tt.elapsed)
					defer cancel()
				}
				var limits []int
				run := func(ctx context.Context, now int64, limit int, _ time.Time) (WorkResult, error) {
					limits = append(limits, limit)
					if slices.Contains(tt.busy, len(limits)) {
						// Another operation asks for the only writer while we have it.
						conn, err := pool.Conn(ctx)
						if err != nil {
							return WorkResult{}, err
						}
						waiter := make(chan error, 1)
						go func() { waiter <- pool.PingContext(ctx) }()
						synctest.Wait()
						if err = conn.Close(); err != nil {
							return WorkResult{}, err
						}
						if err = <-waiter; err != nil {
							return WorkResult{}, err
						}
					}
					return WorkResult{Processed: limit, More: len(limits) < len(tt.want) || tt.cancel}, nil
				}
				batch := newMaintenanceBatch(tt.domain, run, true)
				start := time.Now()
				for {
					more, err := batch.nextRetention(ctx, 123, pool)
					s := batch.sample
					if !s.Accepted || s.Limit != limits[len(limits)-1] || s.Processed != s.Limit ||
						s.WaitCap != (batch.limit == 25) || s.GrowthCap != (batch.limit == 40) {
						t.Fatalf("limits %v, next %d, got %+v", limits, batch.limit, s)
					}
					if tt.cancel {
						if more || !errors.Is(err, context.DeadlineExceeded) {
							t.Fatal(more, err)
						}
						break
					}
					if err != nil {
						t.Fatal(err)
					}
					if !more {
						break
					}
				}
				if !slices.Equal(limits, tt.want) || time.Since(start) != tt.elapsed {
					t.Fatal(limits, time.Since(start))
				}
			})
		})
	}
}

func TestMaintenanceBatchDeadline(t *testing.T) {
	hard := errors.New("storage failure")
	tests := []struct {
		name                            string
		expire, cancelParent, failTwice bool
		result                          WorkResult
		err, want                       error
		calls                           int
	}{
		{name: "unused slice", expire: true, result: WorkResult{More: true}, calls: 2},
		{name: "timed out query", expire: true, err: fmt.Errorf("read: %w", context.DeadlineExceeded), calls: 2},
		{name: "rolled back transaction", expire: true, err: sql.ErrTxDone, calls: 2},
		{name: "still overloaded", expire: true, failTwice: true, result: WorkResult{More: true}, want: context.DeadlineExceeded, calls: 2},
		{name: "empty database confirmed", expire: true, calls: 1},
		{name: "early query timeout", err: context.DeadlineExceeded, want: context.DeadlineExceeded, calls: 1},
		{name: "early closed transaction", err: sql.ErrTxDone, want: sql.ErrTxDone, calls: 1},
		{name: "failed storage", expire: true, err: hard, want: hard, calls: 1},
		{name: "failed storage and timeout", expire: true, err: errors.Join(context.DeadlineExceeded, hard), want: hard, calls: 1},
		{name: "stalled in budget", result: WorkResult{More: true}, want: ErrInvariant, calls: 1},
		{name: "invalid count", expire: true, result: WorkResult{Processed: -1}, want: ErrInvariant, calls: 1},
		{name: "caller canceled", expire: true, cancelParent: true, err: context.DeadlineExceeded, want: context.Canceled, calls: 1},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				calls := 0
				var prior time.Time
				err := drainMaintenanceBatches(ctx, 123, "sessions", func(batch context.Context, now int64, limit int, deadline time.Time) (WorkResult, error) {
					calls++
					if d, ok := batch.Deadline(); !ok || !d.Equal(deadline) || !deadline.After(prior) || now != 123 || limit != WorkerBatchLimit {
						t.Fatalf("batch %d: now=%d limit=%d deadline=%v previous=%v", calls, now, limit, deadline, prior)
					}
					prior = deadline
					if calls > 1 && !tc.failTwice {
						return WorkResult{}, nil
					}
					if tc.expire {
						<-batch.Done()
					}
					if tc.cancelParent {
						cancel()
					}
					return tc.result, tc.err
				})
				if !errors.Is(err, tc.want) || calls != tc.calls {
					t.Fatalf("err=%v calls=%d, want %v and %d", err, calls, tc.want, tc.calls)
				}
			})
		})
	}
}
