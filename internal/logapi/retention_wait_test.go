package logapi

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/logapi/logtest"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

// Hold the single connection until the caller is actually queued, then cross
// the cutoff without changing either account or session.
func checkWaitingLogRead(t *testing.T, parent context.Context, pool *sql.DB, clock *logTestClock, read func(context.Context) (int, error), before, after int) {
	t.Helper()
	ctx, cancel := context.WithTimeout(parent, 3*time.Second)
	defer cancel()
	if got, err := read(ctx); err != nil || got != before {
		t.Fatalf("before cutoff: got %d, want %d: %v", got, before, err)
	}
	conn, err := pool.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	waits := pool.Stats().WaitCount
	done := make(chan error, 1)
	go func() {
		got, err := read(ctx)
		if err == nil && got != after {
			err = fmt.Errorf("after cutoff: got %d, want %d", got, after)
		}
		done <- err
	}()
	for pool.Stats().WaitCount == waits {
		select {
		case err := <-done:
			t.Fatalf("read bypassed occupied pool: %v", err)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-time.After(time.Millisecond):
		}
	}
	clock.Advance(time.Second)
	if err := conn.Close(); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func detailCount[T any](_ T, err error) (int, error) {
	if errors.Is(err, ErrNotFound) {
		return 0, nil
	}
	return 1, err
}

func TestLogRetentionAfterWaitingForAuthorizedSnapshot(t *testing.T) {
	f, reader := newSeparateLogReaders(t, logtest.Accounts{AdminID: 1})
	const cutoff = 110 + requestLogRetentionSeconds
	status := 422 // Only the first log has this status.
	filter := ListFilter{Status: &status}
	steward := mismatchStewardAuthorizer{}
	scope := logSearchScope{role: "user", actorID: logUserOne}
	matches, err := newSearchMatches()
	if err != nil {
		t.Fatal(err)
	}
	defer matches.close()
	if err := matches.add(1, cutoff); err != nil {
		t.Fatal(err)
	}
	if err := matches.flush(); err != nil {
		t.Fatal(err)
	}
	page := pagination.Default()
	for _, tc := range []struct {
		name string
		pool *sql.DB
		read func(context.Context) (int, error)
	}{
		{"user cursor", reader, func(ctx context.Context) (int, error) {
			p, e := f.repo.ListUser(ctx, logUserOne, filter)
			return len(p.Data), e
		}},
		{"admin numbered", reader, func(ctx context.Context) (int, error) {
			q := filter
			q.Page = &page
			p, e := f.repo.ListAdmin(ctx, q)
			return len(p.Data), e
		}},
		{"steward cursor", reader, func(ctx context.Context) (int, error) {
			p, e := f.repo.ListSteward(ctx, 6, filter, steward)
			return len(p.Data), e
		}},
		{"user detail", reader, func(ctx context.Context) (int, error) {
			return detailCount(f.repo.GetUser(ctx, logUserOne, f.selfID, AttemptFilter{}))
		}},
		{"admin detail", f.db, func(ctx context.Context) (int, error) {
			return detailCount(f.repo.GetAdmin(ctx, f.selfID, AttemptFilter{}))
		}},
		{"steward detail", f.db, func(ctx context.Context) (int, error) {
			return detailCount(f.repo.GetSteward(ctx, 6, f.selfID, AttemptFilter{}, steward))
		}},
		{"user export", reader, func(ctx context.Context) (int, error) {
			rows, e := f.repo.ExportUser(ctx, logUserOne, filter)
			return len(rows), e
		}},
		{"admin export", reader, func(ctx context.Context) (int, error) {
			rows, e := f.repo.ExportAdmin(ctx, filter)
			return len(rows), e
		}},
		{"steward export", reader, func(ctx context.Context) (int, error) {
			rows, e := f.repo.ExportSteward(ctx, 6, filter, steward)
			return len(rows), e
		}},
		{"search capture", reader, func(ctx context.Context) (int, error) {
			n := 0
			e := f.repo.collectSearchIDs(ctx, scope, filter, func(int64, int64) error { n++; return nil })
			return n, e
		}},
		{"search page", reader, func(ctx context.Context) (int, error) {
			p, e := f.repo.readSearchPage(ctx, scope, func(now int64) ([]int64, pagination.Metadata, error) { return matches.window(ctx, page, now) })
			if e != nil {
				return 0, e
			}
			return len(p.(Page[UserLogRow]).Data), nil
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			clock := newLogTestClock(cutoff - 1)
			f.repo.now = clock.Now
			checkWaitingLogRead(t, t.Context(), tc.pool, clock, tc.read, 1, 0)
		})
	}
}

func TestDiagnosticRetentionAfterAuthorizedConnectionWait(t *testing.T) {
	f := newDiagnosticReadFixture(t) // Actual administrator login and session.
	api := &diagnosticAPI{repository: f.repo, admin: f.final}
	const completed = 1_800_000_000
	checkWindow := func(summary bool) func(context.Context) (int, error) {
		return func(ctx context.Context) (int, error) {
			from := int64(completed + requestLogRetentionSeconds - 1 - observability.RetentionSeconds)
			req := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/?from=%d&to=%d", from, from+1), nil).WithContext(ctx)
			rec := httptest.NewRecorder()
			api.accessObservations(rec, req, 0, summary)
			return rec.Code, nil
		}
	}
	for _, tc := range []struct {
		name  string
		pool  *sql.DB
		after int
		read  func(context.Context) (int, error)
	}{
		{"source", f.store.DB(), http.StatusNotFound, func(ctx context.Context) (int, error) { return f.call(api, ctx, "source").Code, nil }},
		{"headers", f.store.DB(), http.StatusNotFound, func(ctx context.Context) (int, error) {
			req := httptest.NewRequest(http.MethodGet, "/", nil).WithContext(ctx)
			req.SetPathValue("id", f.requestID)
			rec := httptest.NewRecorder()
			api.headers(rec, req, 0)
			return rec.Code, nil
		}},
		{"access window", f.reader, http.StatusBadRequest, checkWindow(false)},
		{"summary window", f.reader, http.StatusBadRequest, checkWindow(true)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			clock := newLogTestClock(completed + requestLogRetentionSeconds - 1)
			f.repo.now = clock.Now
			checkWaitingLogRead(t, f.actor, tc.pool, clock, tc.read, http.StatusOK, tc.after)
		})
	}
}

// The hold grants known-ID access until its own deadline and audits each
// granted read on the repository's write transaction.
type timedLogHold struct{ until int64 }

func (h timedLogHold) AuthorizeHeldRequestLogRead(ctx context.Context, tx *sql.Tx, id, now int64) (bool, error) {
	if now >= h.until {
		return false, nil
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO held_read_audit VALUES(?,?)`, id, now)
	return err == nil, err
}

func TestQueuedAdminHeldReadUsesCurrentAuditTime(t *testing.T) {
	f, _ := newSeparateLogReaders(t, logtest.Accounts{AdminID: 1})
	const cutoff = 110 + requestLogRetentionSeconds
	f.mustExec(`CREATE TABLE held_read_audit(log_id INTEGER, occurred_at INTEGER)`)
	if err := f.repo.AttachAdminHeldReadAuthorizer(timedLogHold{until: cutoff + 1}); err != nil {
		t.Fatal(err)
	}
	clock := newLogTestClock(cutoff - 1)
	f.repo.now = clock.Now
	read := func(ctx context.Context) (int, error) {
		return detailCount(f.repo.GetAdmin(ctx, f.selfID, AttemptFilter{}))
	}
	checkWaitingLogRead(t, t.Context(), f.db, clock, read, 1, 1)
	checkWaitingLogRead(t, t.Context(), f.db, clock, read, 1, 0)
	var total, atCutoff int
	if err := f.db.QueryRow(`SELECT count(*),count(*) FILTER(WHERE log_id=1 AND occurred_at=?) FROM held_read_audit`, cutoff).Scan(&total, &atCutoff); err != nil || total != 3 || atCutoff != 2 {
		t.Fatalf("held audit total=%d, at cutoff=%d: %v", total, atCutoff, err)
	}
}
