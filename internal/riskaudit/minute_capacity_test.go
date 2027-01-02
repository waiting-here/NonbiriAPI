package riskaudit

import (
	"errors"
	"testing"
	"time"
)

// The counter includes buckets outside this fixture's time window. Exercise
// the real threshold without persisting five million rows in a unit test.
func (f *auditFixture) checkMinutes(used, buckets, gaps, alerts int) {
	f.t.Helper()
	var n, rows, missing, warnings int
	err := f.store.DB().QueryRow(`SELECT rows_used,(SELECT count(*) FROM risk_audit_minutes),
 (SELECT count(*) FROM risk_audit_gaps WHERE reason='capacity'),
 (SELECT count(*) FROM admin_alerts WHERE kind='risk_minute_capacity')
 FROM risk_minute_capacity WHERE id=1`).Scan(&n, &rows, &missing, &warnings)
	if err != nil || n != used || rows != buckets || missing != gaps || warnings != alerts {
		f.t.Fatalf("used/buckets/gaps/alerts=%d/%d/%d/%d, expected %d/%d/%d/%d, err=%v",
			n, rows, missing, warnings, used, buckets, gaps, alerts, err)
	}
}

func TestRiskMinuteCapacityPreservesUpdatesAndCoverage(t *testing.T) {
	f := newAuditFixture(t)
	ctx := t.Context()
	user := f.user(1)
	first := Minute{Epoch: "active", UserID: user, Minute: f.now - 120, Kind: "total", RPMCommitted: 8,
		RPMLimit: 10, ConcurrencyLimit: 1, ConfigRevision: 1, UpdatedAt: f.now - 90}
	other := first
	other.Kind = "self"
	f.exec("UPDATE risk_minute_capacity SET rows_used=4999999")
	if err := f.repository.SaveMinutes(ctx, []Minute{first, other, {}}, nil); !errors.Is(err, ErrInvalid) {
		t.Fatal("invalid end of batch", err)
	}
	f.checkMinutes(4999999, 0, 0, 0)
	if err := f.repository.SaveMinutes(ctx, []Minute{first}, nil); err != nil {
		t.Fatal(err)
	}
	f.checkMinutes(5000000, 1, 0, 0)

	// The collector can flush the same minute several times.
	corrected := first
	corrected.RPMCommitted, corrected.UpdatedAt = 10, f.now
	if err := f.repository.SaveMinutes(ctx, []Minute{other, corrected, other, first}, nil); err != nil {
		t.Fatal(err)
	}
	// An additional category of the same minute still fits at capacity.
	f.checkMinutes(5000000, 1, 0, 0)
	overflow := first
	overflow.Epoch = "missed"
	// A refused insert must leave subsequent equal-clock corrections and
	// stale-write protection intact within the very same batch.
	sameClock := corrected
	sameClock.RPMCommitted++
	if err := f.repository.SaveMinutes(ctx, []Minute{overflow, sameClock, first}, nil); err != nil {
		t.Fatal(err)
	}
	f.checkMinutes(5000000, 1, 1, 1)
	page, err := f.repository.Users(ctx, Actor{Admin: true, UserID: f.admin}, Window{From: first.Minute, To: f.now})
	if err != nil || len(page.Items) != 1 || page.Items[0].RPMCommitted != sameClock.RPMCommitted ||
		page.Items[0].CompleteMinutes != 0 || page.Items[0].IncompleteMinutes != 1 {
		t.Fatalf("partial observation: %+v %v", page, err)
	}
	var losses int
	if err := f.store.DB().QueryRow("SELECT lost_count FROM risk_audit_gaps WHERE reason='capacity'").Scan(&losses); err != nil || losses != 0 {
		t.Fatal("a skipped summary is not a count of failed calls", losses, err)
	}
	other.Epoch = "restarted"
	if err := f.repository.SaveMinutes(ctx, []Minute{other}, nil); err != nil {
		t.Fatal(err)
	}
	f.checkMinutes(5000000, 1, 2, 1)
	f.exec("DELETE FROM users WHERE id=?", user)
	f.checkMinutes(4999999, 0, 2, 1)
	first.UserID = f.user(1)
	other.Minute, other.UpdatedAt = f.now, f.now
	if err := f.repository.SaveMinutes(ctx, []Minute{first, other}, nil); err != nil {
		t.Fatal(err)
	}
	// A late observation for the retired account consumes no slot or gap.
	f.checkMinutes(5000000, 1, 2, 1)
	other.UserID = first.UserID
	if err := f.repository.SaveMinutes(ctx, []Minute{other}, nil); err != nil {
		t.Fatal(err)
	}
	// A second full period reuses a still-open notice.
	f.checkMinutes(5000000, 1, 3, 1)
}

func TestRiskMinuteCorrectionsAvoidInsertTriggersAndRemainAtomic(t *testing.T) {
	f := newAuditFixture(t)
	ctx := t.Context()
	first := Minute{Epoch: "active", UserID: f.user(1), Minute: f.now - 60, Kind: "self", ConfigRevision: 1, UpdatedAt: f.now - 50}
	if err := f.repository.SaveMinutes(ctx, []Minute{first}, nil); err != nil {
		t.Fatal(err)
	}
	// A second flush can contain both corrections and a previously absent category.
	// Neither should visit the insert-only capacity check for an existing bucket.
	f.exec(`CREATE TRIGGER reject_minute_insert BEFORE INSERT ON risk_audit_minutes
 BEGIN SELECT RAISE(ABORT,'unexpected minute insert'); END`)
	first.UpdatedAt++
	total := first
	total.Kind = "total"
	total.UpdatedAt++
	if err := f.repository.SaveMinutes(ctx, []Minute{first, total}, nil); err != nil {
		t.Fatal(err)
	}
	later := total
	later.UpdatedAt++
	newBucket := later
	newBucket.Epoch = "restarted"
	if err := f.repository.SaveMinutes(ctx, []Minute{later, newBucket}, nil); !errors.Is(err, ErrUnavailable) {
		t.Fatal("expected insert failure", err)
	}
	var selfClock, totalClock int64
	err := f.store.DB().QueryRow("SELECT self_updated_at,total_updated_at FROM risk_audit_minutes").Scan(&selfClock, &totalClock)
	if err != nil || selfClock != first.UpdatedAt || totalClock != total.UpdatedAt {
		t.Fatalf("expected committed correction and rolled-back second flush, clocks=%d/%d, err=%v", selfClock, totalClock, err)
	}
	f.checkMinutes(1, 1, 0, 0)
}

func TestRiskMinuteCapacityAboveLimitResumesAfterRetention(t *testing.T) {
	f := newAuditFixture(t)
	ctx := t.Context()
	user := f.user(1)
	save := func(at int64) {
		t.Helper()
		if err := f.repository.SaveMinutes(ctx, []Minute{{Epoch: "old", UserID: user,
			Minute: at, Kind: "total", ConfigRevision: 1, UpdatedAt: f.now}}, nil); err != nil {
			t.Fatal(err)
		}
	}
	cutoff := f.now - int64(Retention/time.Second)
	save(cutoff - 120)
	save(cutoff - 60)
	f.checkMinutes(2, 2, 0, 0)
	f.exec("UPDATE risk_minute_capacity SET rows_used=5000001")
	save(f.now - 180)
	f.checkMinutes(5000001, 2, 1, 1)
	f.exec("UPDATE admin_alerts SET resolved=1,resolved_at=?,resolution_kind='manual' WHERE kind='risk_minute_capacity'", f.now)
	cleanup := func() {
		t.Helper()
		work, err := f.repository.CleanupBatch(ctx, time.Unix(f.now, 0), 1)
		if err != nil || work.Deleted != 1 {
			t.Fatalf("expiry: %+v %v", work, err)
		}
	}
	cleanup()
	save(f.now - 120)
	f.checkMinutes(5000000, 1, 2, 1)
	cleanup()
	save(f.now - 60)
	f.checkMinutes(5000000, 1, 2, 1)
	save(f.now)
	f.checkMinutes(5000000, 1, 3, 2)
}

func TestRiskMinuteCapacityRetriesFailedAlertWithoutInflatingGaps(t *testing.T) {
	f := newAuditFixture(t)
	ctx := t.Context()
	first := Minute{Epoch: "running", UserID: f.user(1), Minute: f.now - 60, Kind: "total",
		ConfigRevision: 1, UpdatedAt: f.now}
	f.exec("UPDATE risk_minute_capacity SET rows_used=4999999")
	if err := f.repository.SaveMinutes(ctx, []Minute{first}, nil); err != nil {
		t.Fatal(err)
	}
	stale := first
	stale.UpdatedAt--
	if err := f.repository.SaveMinutes(ctx, []Minute{stale}, nil); err != nil {
		t.Fatal(err)
	}
	f.checkMinutes(5000000, 1, 0, 0)

	second := first
	second.Kind = "self"
	second.UserID = f.user(1)
	gaps := []Gap{{Epoch: first.Epoch, Minute: first.Minute, Reason: "capacity", LostCount: 3}}
	f.exec(`CREATE TRIGGER fail_notice BEFORE INSERT ON admin_alerts
 WHEN NEW.kind='risk_minute_capacity' BEGIN SELECT RAISE(ABORT,'notice unavailable'); END`)
	if err := f.repository.SaveMinutes(ctx, []Minute{second}, gaps); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("missing alert must retry the batch: %v", err)
	}
	f.checkMinutes(5000000, 1, 0, 0)
	f.exec("DROP TRIGGER fail_notice")
	if err := f.repository.SaveMinutes(ctx, []Minute{second}, gaps); err != nil {
		t.Fatal(err)
	}
	if err := f.repository.SaveMinutes(ctx, []Minute{second}, nil); err != nil {
		t.Fatal(err)
	}
	f.checkMinutes(5000000, 1, 1, 1)
	var losses int
	if err := f.store.DB().QueryRow("SELECT lost_count FROM risk_audit_gaps WHERE reason='capacity'").Scan(&losses); err != nil || losses != 3 {
		t.Fatalf("only the collector's reported losses should be counted: %d, %v", losses, err)
	}
}
