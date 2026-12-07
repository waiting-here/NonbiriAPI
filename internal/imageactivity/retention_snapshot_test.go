package imageactivity

import (
	"context"
	"testing"
	"time"
)

func TestRetentionCollectsExpiredDiscoveryBeforeUpstream(t *testing.T) {
	f := newFixture(t)
	f.configure(t)
	var old int64
	if err := f.database.QueryRow("SELECT upstream_revision FROM image_capability_snapshots").Scan(&old); err != nil {
		t.Fatal(err)
	}
	current, err := f.service.GetUpstream(f.ctx(f.admin), f.admin)
	if err != nil {
		t.Fatal(err)
	}
	f.settings.ExpectedRevision = current.Revision
	f.settings.Secret = SecretInput{Mode: "keep"}
	f.settings.RPM++
	if _, err = f.service.PutUpstream(f.ctx(f.admin), f.admin, f.key(), f.settings); err != nil {
		t.Fatal(err)
	}
	// A still-valid snapshot must protect its revision even without a refresh receipt.
	if _, err = f.database.Exec("DELETE FROM image_model_refreshes"); err != nil {
		t.Fatal(err)
	}
	verify := func(snapshots, revisions int) {
		t.Helper()
		var a, b, c, d int
		if err := f.database.QueryRow("SELECT (SELECT count(*) FROM image_capability_snapshots),(SELECT count(*) FROM image_capability_candidates),(SELECT count(*) FROM image_upstream_revisions WHERE revision=?),(SELECT count(*) FROM image_upstream_revisions WHERE revision=(SELECT upstream_revision FROM image_activity_state))", old).Scan(&a, &b, &c, &d); err != nil || a != snapshots || b != snapshots || c != revisions || d != 1 {
			t.Fatal(a, b, c, d, err)
		}
	}
	verify(1, 1)
	f.now.Add(86400 - 1)
	if _, err = f.service.Retain(t.Context(), f.now.Load(), 100, 2*time.Second); err != nil {
		t.Fatal(err)
	}
	verify(1, 1)
	f.now.Add(1)
	for _, remaining := range []int{1, 0} {
		work, err := f.service.Retain(t.Context(), f.now.Load(), 1, 2*time.Second)
		if err != nil || work.Processed != 1 {
			t.Fatal(work, err)
		}
		verify(0, remaining)
	}
}

func TestRetentionReportsCleanupFailureAndResumes(t *testing.T) {
	f := newFixture(t)
	f.configure(t)
	const id = "img_000000000000000000001A"
	const busy = "img_000000000000000000000A"
	now := f.now.Load()
	for _, taskID := range []string{busy, id} {
		_, err := f.database.Exec(`INSERT INTO image_activity_tasks(id,state,finance_state,slot_state,ledger_rows_remaining,created_at,updated_at,queue_deadline,execution_timeout_seconds,completed_at,upstream_revision,control_id,cleanup_deadline)
 SELECT ?,'failed','deleted','held',zeroblob(16),?,?,?,60,?,upstream_revision,control_id,? FROM image_model_refreshes`, taskID, now, now, now, now, now)
		if err != nil {
			t.Fatal(err)
		}
	}
	f.service.jobsMu.Lock()
	f.service.jobs[busy] = true
	f.service.jobsMu.Unlock()
	if _, err := f.database.Exec("CREATE TEMP TRIGGER block_cleanup BEFORE UPDATE OF upstream_revision ON image_activity_tasks BEGIN SELECT RAISE(ABORT,'storage error'); END"); err != nil {
		t.Fatal(err)
	}
	if result, err := f.service.Retain(t.Context(), now, 1, 2*time.Second); err == nil || result.Processed != 0 {
		t.Fatal("failed cleanup reported progress", result, err)
	}
	if _, err := f.database.Exec("DROP TRIGGER block_cleanup"); err != nil {
		t.Fatal(err)
	}
	if result, err := f.service.Retain(t.Context(), now, 100, 2*time.Second); err != nil || result.Processed != 1 || result.More {
		t.Fatal(result, err)
	}
	var paused bool
	var slot string
	if err := f.database.QueryRow(`SELECT protection_paused,slot_state FROM image_activity_tasks t JOIN image_upstream_control c ON c.id=t.control_id WHERE t.id=? AND t.upstream_revision IS NULL`, id).Scan(&paused, &slot); err != nil || !paused || slot != "uncertain" {
		t.Fatal(paused, slot, err)
	}
	writer, err := f.database.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Rollback()
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	if r, err := f.service.Retain(ctx, now, 100, 2*time.Second); err != nil || r.Processed != 0 || r.More {
		t.Fatal("idle retention needed writer", r, err)
	}
}
