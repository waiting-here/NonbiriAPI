package observability

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"testing/synctest"
	"time"
)

func TestDatabaseInFlightTimeSpansWindows(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := NewPerformance()
		ctx := p.Context(context.Background())
		finish := databaseTimer(ctx, "transaction", "lake_checkpoint")
		time.Sleep(time.Minute)
		row := p.Drain()[0]
		if row.Completed != 0 || row.Active != 1 || row.ActiveMS != 60000 || row.MaxMS != 0 {
			t.Fatalf("unfinished transaction = %+v", row)
		}
		time.Sleep(2 * time.Second)
		finish(nil)
		finish(nil)
		row = p.Drain()[0]
		if row.Completed != 1 || row.Active != 0 || row.ActiveMS != 2000 || row.MaxMS != 62000 {
			t.Fatalf("completed transaction = %+v", row)
		}
		if rows := p.Drain(); len(rows) != 0 {
			t.Fatalf("unexpected empty-window samples = %+v", rows)
		}
	})
}

func TestDatabasePhasesRejectUnregisteredLabels(t *testing.T) {
	p := NewPerformance()
	ctx := p.Context(context.Background())
	DatabaseOperation(nil, "lake_checkpoint")(nil)
	DatabasePhase(ctx, "private-user", "read")(nil)
	DatabasePhase(ctx, "lake_checkpoint", "private-query")(nil)
	DatabaseOperation(ctx, "private-user")(nil)
	LifecycleStage(ctx, "private-phase", "claims")(nil)
	LifecycleStage(ctx, "recovery", "private-user")(nil)
	var timer RetentionTimer
	timer.Begin(ctx, "private-user")(RetentionBatch{Limit: 1}, false, nil)
	CompletionStage(ctx, "private-user")(nil)
	RiskScanStage(ctx, "private-user", "group")(nil)
	RiskScanStage(ctx, "user_ips", "private-filter")(nil)
	RiskScanStage(ctx, "users", "expiry")(nil)
	RiskScanStage(ctx, "private-user", "expiry")(nil)
	RiskScanStage(ctx, "", "next")(nil)
	LogReadPhase(ctx, "private-user", "count")(nil)
	LogReadPhase(ctx, "admin", "private-model")(nil)
	if rows := p.Drain(); len(rows) != 0 {
		t.Fatalf("unregistered labels recorded: %+v", rows)
	}
	finish := DatabasePhase(ctx, "lake_checkpoint", "rules")
	finish(errors.New("private-error"))
	finish(nil)
	if rows := p.Drain(); len(rows) != 1 || rows[0].Route != "phase.rules.lake_checkpoint" || rows[0].Failures != 1 || rows[0].Completed != 1 {
		t.Fatalf("phase result = %+v", rows)
	}
	DatabaseOperation(ctx, "claim_response_headers")(nil)
	if rows := p.Drain(); len(rows) != 1 || rows[0].Route != "operation.claim_response_headers" || rows[0].Completed != 1 {
		t.Fatalf("response headers label missing: %+v", rows)
	}
	RiskScanStage(ctx, "shared_ips", "next")(context.DeadlineExceeded)
	if rows := p.Drain(); len(rows) != 1 || rows[0].Route != "risk_scan.shared_ips.next" || rows[0].Canceled != 1 {
		t.Fatalf("scan timeout = %+v", rows)
	}
	LifecycleStage(ctx, "retention", "sessions")(context.Canceled)
	if rows := p.Drain(); len(rows) != 1 || rows[0].Route != "operation.lifecycle_retention.sessions" || rows[0].Canceled != 1 {
		t.Fatalf("lifecycle result = %+v", rows)
	}
}

func TestRetentionTimerExcludesOtherTurnsAcrossWindows(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := NewPerformance()
		ctx := p.Context(t.Context())
		var lake, other RetentionTimer
		first := lake.Begin(ctx, "lake_notes")
		time.Sleep(25 * time.Millisecond)
		first(RetentionBatch{Limit: 100, Processed: 73, Accepted: true, WaitCap: true}, true, nil)
		first(RetentionBatch{Limit: 50}, false, nil)
		next := other.Begin(ctx, "fishing")
		time.Sleep(time.Second)
		rows := p.Drain()
		if len(rows) != 2 || rows[0].Active != 1 || rows[0].ActiveMS != 1000 ||
			rows[1].Active != 0 || rows[1].ActiveMS != 25 || rows[1].Completed != 0 {
			t.Fatalf("first window: %+v", rows)
		}
		want := RetentionPerformance{Batches: 1, LimitSum: 100, Accepted: 1, Processed: 73, WaitCaps: 1}
		saved := rows[1].Retention
		if rows[0].Retention != nil || saved == nil || *saved != want {
			t.Fatalf("unfinished or repeated batch counted: %+v, %+v", rows[0].Retention, saved)
		}
		time.Sleep(2 * time.Second)
		next(RetentionBatch{Limit: 100}, false, context.DeadlineExceeded)
		recovered := LifecycleStage(ctx, "recovery", "idempotency")
		time.Sleep(3 * time.Second)
		recovered(nil)
		last := lake.Begin(ctx, "lake_notes")
		time.Sleep(15 * time.Millisecond)
		last(RetentionBatch{Limit: 25}, false, errors.New("write failed"))
		last(RetentionBatch{Limit: 100}, false, nil)
		rows = p.Drain()
		if len(rows) != 3 || rows[0].MaxMS != 3000 ||
			rows[1].Completed != 1 || rows[1].Canceled != 1 || rows[1].Failures != 0 || rows[1].MaxMS != 3000 ||
			rows[2].Route != "operation.lifecycle_retention.lake_notes" || rows[2].Active != 0 || rows[2].ActiveMS != 15 ||
			rows[2].Completed != 1 || rows[2].MaxMS != 40 || rows[2].Failures != 1 || rows[2].Canceled != 0 {
			t.Fatalf("final window: %+v", rows)
		}
		if *saved != want || rows[0].Retention != nil ||
			rows[1].Retention == nil || *rows[1].Retention != (RetentionPerformance{Batches: 1, LimitSum: 100}) ||
			rows[2].Retention == nil || *rows[2].Retention != (RetentionPerformance{Batches: 1, LimitSum: 25}) {
			t.Fatalf("batch counts crossed windows: %+v %+v %+v", saved, rows[1].Retention, rows[2].Retention)
		}
	})
}

func TestCompletionQueueTimingAndFixedBatchCounts(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := NewPerformance()
		ctx := p.Context(t.Context())
		first := DatabasePhase(ctx, "claim_attempt", "queue")
		second := DatabasePhase(ctx, "claim_attempt", "queue")
		time.Sleep(10 * time.Millisecond)
		rows := p.Drain()
		if len(rows) != 1 || rows[0].Active != 2 || rows[0].Peak != 2 || rows[0].ActiveMS != 20 {
			t.Fatalf("queue gauge and elapsed time: %+v", rows)
		}
		first(nil)
		second(context.Canceled)
		CompletionStage(ctx, "batch_4")(nil)
		CompletionStage(ctx, "batch_5")(nil)
		CompletionStage(ctx, "overflow")(nil)
		rows = p.Drain()
		if len(rows) != 3 || rows[0].Route != "completion.batch_4" || rows[0].Completed != 1 || rows[1].Route != "completion.overflow" || rows[2].Canceled != 1 || rows[2].Completed != 2 || rows[2].Active != 0 {
			t.Fatalf("batch counts or queue outcomes: %+v", rows)
		}
	})
}

func TestMeasuredTransactionSeparatesAcquisitionAndReturnsConnection(t *testing.T) {
	database, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	database.SetMaxOpenConns(1)
	p := NewPerformance()
	ctx := p.Context(context.Background())
	held, err := database.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	waitCtx, cancel := context.WithTimeout(ctx, 20*time.Millisecond)
	defer cancel()
	if _, _, err := BeginMeasuredTx(waitCtx, database, nil, "catalog"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("blocked acquisition = %v", err)
	}
	_ = held.Close()
	rows := p.Drain()
	if len(rows) != 1 || rows[0].Route != "connection.catalog" || rows[0].Canceled != 1 || rows[0].Active != 0 {
		t.Fatalf("acquisition report = %+v", rows)
	}
	tx, finish, err := BeginMeasuredTx(ctx, database, nil, "catalog")
	if err != nil {
		t.Fatal(err)
	}
	_, queryErr := tx.ExecContext(ctx, "SELECT missing FROM missing_table")
	if queryErr == nil {
		t.Fatal("invalid query succeeded")
	}
	finish(queryErr)
	finish(queryErr)
	if database.Stats().InUse != 0 {
		t.Fatal("failed transaction retained a connection")
	}
	rows = p.Drain()
	if len(rows) != 2 || rows[1].Route != "transaction.catalog" || rows[1].Failures != 1 || rows[1].ServerErrors != 0 || rows[1].Completed != 1 {
		t.Fatalf("transaction report = %+v", rows)
	}
	tx, finish, err = BeginMeasuredTx(ctx, database, nil, "catalog")
	if err != nil {
		t.Fatal(err)
	}
	err = tx.Commit()
	finish(err)
	if err != nil || database.Stats().InUse != 0 {
		t.Fatalf("commit = %v, stats = %+v", err, database.Stats())
	}
}

func TestHTTPWindowPeakDoesNotSumRoutePeaksOrDatabaseWork(t *testing.T) {
	p := NewPerformance()
	first := p.begin(performanceKey{"/api/me", "GET"})
	p.begin(performanceKey{"transaction.catalog", ""})(time.Millisecond, 0, false, false)
	first(time.Millisecond, 0, false, false)
	second := p.begin(performanceKey{"/v1/models", "GET"})
	_, totals := p.drain()
	if totals.Completed != 1 || totals.Active != 1 || totals.Peak != 1 {
		t.Fatalf("first HTTP window = %+v", totals)
	}
	second(time.Second, 0, false, true)
	_, totals = p.drain()
	if totals.Completed != 1 || totals.Active != 0 || totals.Peak != 1 {
		t.Fatalf("second HTTP window = %+v", totals)
	}
	_, totals = p.drain()
	if totals != (HTTPPerformance{}) {
		t.Fatalf("empty HTTP window = %+v", totals)
	}
}

func TestSessionReadAndWriteHaveSeparateFixedMetrics(t *testing.T) {
	p := NewPerformance()
	ctx := p.Context(t.Context())
	for _, operation := range []string{"session", "session_read", "session_private-user"} {
		databaseTimer(ctx, "connection", operation)(nil)
	}
	rows := p.Drain()
	if len(rows) != 2 || rows[0].Route != "connection.session" || rows[1].Route != "connection.session_read" {
		t.Fatalf("session pool phases were not separated anonymously: %+v", rows)
	}
}
