package idempotency_test

import (
	"context"
	"database/sql"
	"fmt"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

func insertMaintenanceReceipt(t *testing.T, database *sql.DB, expires int64, seed byte) {
	t.Helper()
	if _, err := database.Exec(`INSERT OR IGNORE INTO users(id,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at) VALUES(42,zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),1,1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`INSERT INTO resource_operation_status(actor_scope_hash,key_hash,user_id,stage,status,result_json,created_at,expires_at) VALUES(?,?,42,'endpoint','recorded','{"endpoint_id":"17"}',?,?)`, maintenanceHash(seed), maintenanceHash(seed+32), expires-idempotency.ReplayWindowSeconds, expires); err != nil {
		t.Fatal(err)
	}
}

func maintenanceReceiptCount(t *testing.T, database *sql.DB) int {
	t.Helper()
	var count int
	if err := database.QueryRow(`SELECT count(*) FROM resource_operation_status`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	return count
}

func TestMaintenanceResourceReceiptsShareBoundedBatchAndExactExpiry(t *testing.T) {
	for _, recover := range []bool{false, true} {
		t.Run(map[bool]string{false: "retention", true: "recovery"}[recover], func(t *testing.T) {
			store := openStore(t)
			maintenance := idempotency.NewMaintenance(store.DB())
			run := maintenance.Retain
			if recover {
				run = maintenance.Recover
			}
			insertMaintenanceRecord(t, store.DB(), idempotency.ScopeControlMutation, "completed", maintenanceDecisionNow, 1)
			insertMaintenanceRecord(t, store.DB(), idempotency.ScopeModelDiscovery, "completed", maintenanceDecisionNow-1, 2)
			insertMaintenanceReceipt(t, store.DB(), maintenanceDecisionNow, 1)
			insertMaintenanceReceipt(t, store.DB(), maintenanceDecisionNow-1, 2)
			insertMaintenanceReceipt(t, store.DB(), maintenanceDecisionNow+1, 3)
			result, err := run(context.Background(), maintenanceDecisionNow, 3, maintenanceDeadline())
			if err != nil || result != (idempotency.MaintenanceResult{Processed: 3, More: true}) {
				t.Fatalf("mixed first batch = (%+v,%v)", result, err)
			}
			if maintenanceReceiptCount(t, store.DB()) != 2 {
				t.Fatal("projection deletion exceeded remaining batch capacity")
			}
			result, err = run(context.Background(), maintenanceDecisionNow, 3, maintenanceDeadline())
			if err != nil || result != (idempotency.MaintenanceResult{Processed: 1}) {
				t.Fatalf("last projection batch = (%+v,%v)", result, err)
			}
			if maintenanceReceiptCount(t, store.DB()) != 1 {
				t.Fatal("post-boundary receipt was removed")
			}
			result, err = run(context.Background(), maintenanceDecisionNow+1, 3, maintenanceDeadline())
			if err != nil || result != (idempotency.MaintenanceResult{Processed: 1}) || maintenanceReceiptCount(t, store.DB()) != 0 {
				t.Fatalf("next boundary batch = (%+v,%v)", result, err)
			}
		})
	}
}

func TestMaintenanceRecoveryPreservesUnexpiredReceiptAndRollbackIsAtomic(t *testing.T) {
	store := openStore(t)
	maintenance := idempotency.NewMaintenance(store.DB())
	insertMaintenanceRecord(t, store.DB(), idempotency.ScopeControlMutation, "accepted", maintenanceDecisionNow+1, 1)
	insertMaintenanceReceipt(t, store.DB(), maintenanceDecisionNow+1, 1)
	result, err := maintenance.Recover(context.Background(), maintenanceDecisionNow, 100, maintenanceDeadline())
	if err != nil || result != (idempotency.MaintenanceResult{Processed: 1}) || maintenanceReceiptCount(t, store.DB()) != 1 {
		t.Fatalf("live receipt recovery = (%+v,%v)", result, err)
	}
	insertMaintenanceRecord(t, store.DB(), idempotency.ScopeControlMutation, "completed", maintenanceDecisionNow, 2)
	insertMaintenanceReceipt(t, store.DB(), maintenanceDecisionNow, 2)
	if _, err := store.DB().Exec(`CREATE TRIGGER reject_receipt_cleanup BEFORE DELETE ON resource_operation_status BEGIN SELECT RAISE(ABORT,'receipt cleanup rejected'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := maintenance.Retain(context.Background(), maintenanceDecisionNow, 100, maintenanceDeadline()); err == nil {
		t.Fatal("cleanup failure succeeded")
	}
	if !maintenanceRecordExists(t, store.DB(), idempotency.ScopeControlMutation, 2) || maintenanceReceiptCount(t, store.DB()) != 2 {
		t.Fatal("failed mixed cleanup partially committed")
	}
}

func TestMaintenanceDiscoveryHeadersUseTerminalTimeAndShareBudget(t *testing.T) {
	store := openStore(t)
	db := store.DB()
	maintenance := idempotency.NewMaintenance(db, store.ReadDB())
	const cutoff = maintenanceDecisionNow - idempotency.ReplayWindowSeconds
	const first = "op_000000000000000000001A"
	const second = "op_000000000000000000002A"
	insertMaintenanceReceipt(t, db, maintenanceDecisionNow+1, 1)
	insertMaintenanceRecord(t, db, idempotency.ScopeModelDiscovery, "completed", maintenanceDecisionNow+1, 1)
	if _, err := db.Exec(`UPDATE resource_operation_status SET stage='source_refresh',status='in_progress',
 result_json=json_object('operation_id',?) WHERE user_id=42`, second); err != nil {
		t.Fatal(err)
	}
	// The first operation finished later than its replay. A still-queryable
	// status for the second must survive even if its header predates it.
	if _, err := db.Exec(`INSERT INTO accepted_operations
 (id,kind,actor_user_id,actor_role,payload_hash,state,created_at,terminal_at) VALUES
 (?,'model_discovery',42,'user',zeroblob(32),'completed',?,?),
 (?,'model_discovery',42,'user',zeroblob(32),'completed',?,?)`,
		first, cutoff-120, cutoff, second, cutoff-120, cutoff-60); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO discovery_runs
 (source_revision_snapshot,operation_id,result_generation,authorization_kind,state,started_at,completed_at,model_count)
 VALUES(1,?,1,'legacy','succeeded',?,?,3)`, first, cutoff-120, cutoff); err != nil {
		t.Fatal(err)
	}
	check := func(now int64, limit int, want idempotency.MaintenanceResult) {
		t.Helper()
		got, err := maintenance.Retain(t.Context(), now, limit, maintenanceDeadline())
		if err != nil || got != want {
			t.Fatalf("retention at %d = (%+v, %v), want %+v", now, got, err, want)
		}
	}
	check(maintenanceDecisionNow-1, 100, idempotency.MaintenanceResult{})
	if got, err := maintenance.Recover(t.Context(), maintenanceDecisionNow, 100, maintenanceDeadline()); err != nil || got != (idempotency.MaintenanceResult{}) {
		t.Fatalf("recovery touched a technical header: %+v, %v", got, err)
	}
	check(maintenanceDecisionNow, 1, idempotency.MaintenanceResult{Processed: 1})
	var intact bool
	if err := db.QueryRow(`SELECT EXISTS(SELECT 1 FROM discovery_runs WHERE operation_id=? AND model_count=3)
 AND NOT EXISTS(SELECT 1 FROM accepted_operations WHERE id=?)
 AND EXISTS(SELECT 1 FROM accepted_operations WHERE id=?)`, first, first, second).Scan(&intact); err != nil || !intact {
		t.Fatalf("discovery results or live headers changed: %v", err)
	}
	check(maintenanceDecisionNow+1, 2, idempotency.MaintenanceResult{Processed: 2, More: true})
	check(maintenanceDecisionNow+1, 1, idempotency.MaintenanceResult{Processed: 1})
}

func TestMaintenanceDiscoveryHeadersLeaveOtherOwnersAndChildrenIntact(t *testing.T) {
	store := openStore(t)
	db := store.DB()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	headerID := func(n int) string { return fmt.Sprintf("op_%021dA", n) }
	for i, kind := range []string{
		"model_discovery", "model_discovery", "model_discovery", "model_discovery",
		"image_model_discovery", "image_upstream_resume", "maintenance_enable", "report_indexing", "report_approved_processing",
	} {
		exec(`INSERT INTO accepted_operations(id,kind,payload_hash,state,created_at,terminal_at)
 VALUES(?,?,zeroblob(32),'completed',1,2)`, headerID(i), kind)
	}
	exec(`INSERT INTO accepted_operations(id,kind,payload_hash,state,last_error_class,created_at,terminal_at) VALUES
 (?,'model_discovery',zeroblob(32),'accepted',NULL,1,NULL),
 (?,'model_discovery',zeroblob(32),'running',NULL,1,NULL),
 (?,'model_discovery',zeroblob(32),'failed_retryable','db_busy',1,NULL),
 (?,'model_discovery',zeroblob(32),'failed_blocked','invariant_violation',1,2)`,
		headerID(9), headerID(10), headerID(11), headerID(12))
	// The foreign keys permit children of an unexpected kind. Even expired
	// diagnostics and audits must be collected only by their own workers.
	exec(`INSERT INTO request_error_bodies(operation_id,attempt_seq,event_seq,content_type,body,bytes_saved,truncated,save_state,created_at,expires_at)
 VALUES(?,1,1,'text/plain',zeroblob(1),1,0,'saved',1,2)`, headerID(1))
	const control = "iup_000000000000000000001A"
	exec(`INSERT INTO image_upstream_control(id,identity_hash,rpm_limit,concurrency_limit,protection_paused,protection_reason,protection_revision,updated_at)
 VALUES(?,zeroblob(32),60,1,0,'',1,1)`, control)
	exec(`INSERT INTO image_upstream_revisions(revision,control_id,base_url,secret_context,secret_ciphertext,adapter_json,image_origins_json,
 per_user_limit,global_limit,queue_timeout_seconds,execution_timeout_seconds,memory_budget_mib,created_at)
 VALUES(1,?,'https://fixture.invalid',zeroblob(16),'fixture','{}','[]',1,100,60,60,512,1)`, control)
	exec(`INSERT INTO image_model_refreshes(operation_id,upstream_revision,control_id,state,created_at,deadline,completed_at)
 VALUES(?,1,?,'failed',1,61,2)`, headerID(2), control)
	exec(`INSERT INTO image_upstream_resume_audits(operation_id,control_id,previous_revision,resulting_revision,reason,created_at)
 VALUES(?,?,1,2,'resume',1)`, headerID(3), control)
	got, err := idempotency.NewMaintenance(db).Retain(t.Context(), maintenanceDecisionNow, 100, maintenanceDeadline())
	if err != nil || got != (idempotency.MaintenanceResult{Processed: 1}) {
		t.Fatalf("expected only the unreferenced discovery header to expire, got %+v, %v", got, err)
	}
	var intact bool
	if err := db.QueryRow(`SELECT NOT EXISTS(SELECT 1 FROM accepted_operations WHERE id=?)
 AND EXISTS(SELECT 1 FROM request_error_bodies WHERE operation_id=?)
 AND EXISTS(SELECT 1 FROM image_model_refreshes WHERE operation_id=?)
 AND EXISTS(SELECT 1 FROM image_upstream_resume_audits WHERE operation_id=?)`,
		headerID(0), headerID(1), headerID(2), headerID(3)).Scan(&intact); err != nil || !intact {
		t.Fatalf("unexpected cascade or missed cleanup: %v", err)
	}
}
