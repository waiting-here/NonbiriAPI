package dbtest

import (
	"database/sql"
	_ "embed"
	"fmt"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db/donorreceipt"
	fixtureddl "github.com/waiting-here/NonbiriAPI/internal/dbtest/ddl"
	"github.com/waiting-here/NonbiriAPI/internal/riskaudit/minutestore"
)

// WalkReleasedSchemas visits every supported synthetic source from newest
// to oldest. The visitor must copy the database before modifying it.
func WalkReleasedSchemas(t *testing.T, source *sql.DB, visit func(int)) {
	t.Helper()
	restoreThrough(t, source, 54, visit)
}

func restoreThrough(t *testing.T, source *sql.DB, want int, visit func(int)) {
	t.Helper()
	for _, step := range []struct {
		version int
		restore func(*testing.T, *sql.DB)
	}{
		{65, RestoreSchema65Fixture},
		{64, restoreSchema64},
		{63, restoreSchema63},
		{62, restoreSchema62},
		{59, restoreSchema59},
		{56, restoreSchema56},
		{55, restoreSchema55},
		{54, restoreSchema54},
	} {
		step.restore(t, source)
		if visit != nil {
			visit(step.version)
		}
		if step.version == want {
			return
		}
	}
	t.Fatalf("no synthetic source for schema %d", want)
}

// RestoreSchema54Fixture reconstructs the released layout around synthetic
// in-flight work, so upgrade and settlement tests exercise the same source.
func RestoreSchema54Fixture(t *testing.T, source *sql.DB) {
	t.Helper()
	restoreThrough(t, source, 54, nil)
}

func restoreSchema54(t *testing.T, source *sql.DB) {
	t.Helper()
	for _, statement := range []string{
		"DROP TRIGGER whale_master_insert",
		"DROP TRIGGER whale_master_update",
		"DROP TRIGGER whale_record_footprint",
		"DROP TABLE whale_haven_footprints",
		"DROP TABLE whale_haven_events",
		"DROP TABLE whale_haven_movements",
		"DROP TABLE whale_haven_assets",
		"DROP TABLE whale_haven_receipts",
		"DROP TABLE whale_haven_pins",
		"DROP TABLE whale_haven_daily",
		"DROP TABLE whale_haven_wage_fractions",
		"DROP TABLE whale_haven_visits",
		"DROP TABLE whale_haven_profiles",
		"DROP TABLE whale_haven_master_history",
		"DROP TABLE whale_haven_settings",
		"DROP TABLE request_attempt_backoffs",
		"ALTER TABLE request_attempts DROP COLUMN streak_after",
		"ALTER TABLE request_attempts DROP COLUMN streak_before",
		"ALTER TABLE request_attempts DROP COLUMN streak_effect",
		"DROP TRIGGER google_model_target_update",
		"DROP TRIGGER google_model_target_delete",
		"DROP TABLE donation_service_model_cooldowns",
		"DROP INDEX idx_retry_pending_health",
		"ALTER TABLE dispatch_retry_after_observations DROP COLUMN pending_health_id",
		"DROP INDEX idx_donation_keys_due_expiry",
	} {
		if _, err := source.ExecContext(t.Context(), statement); err != nil {
			t.Fatal(err)
		}
	}
	for _, column := range []string{"historical_costs_partial", "price_reserved_mag", "calls_reserved", "price_used_mag", "calls_used", "price_limit_mag", "call_limit_mag"} {
		if _, err := source.ExecContext(t.Context(), "ALTER TABLE donation_model_quotas DROP COLUMN "+column); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := source.ExecContext(t.Context(), "UPDATE schema_state SET version=54"); err != nil {
		t.Fatal(err)
	}
}

// RestoreSchema55Fixture removes only the optional attendance presentation.
func RestoreSchema55Fixture(t *testing.T, source *sql.DB) {
	t.Helper()
	restoreThrough(t, source, 55, nil)
}

func restoreSchema55(t *testing.T, source *sql.DB) {
	t.Helper()
	if _, err := source.ExecContext(t.Context(), `ALTER TABLE attendance_periods DROP COLUMN cover;
ALTER TABLE attendance_tiers DROP COLUMN featured;
UPDATE schema_state SET version=55`); err != nil {
		t.Fatal(err)
	}
}

//go:embed testdata/schema56_caller_errors.sql.txt
var schema56CallerErrors string

// RestoreSchema56Fixture reinstates the v1.4.2 layout before companion games.
func RestoreSchema56Fixture(t *testing.T, source *sql.DB) {
	t.Helper()
	restoreThrough(t, source, 56, nil)
}

func restoreSchema56(t *testing.T, source *sql.DB) {
	t.Helper()
	RestoreSchema56GameCancellation(t, source)
	if _, err := source.ExecContext(t.Context(), schema56CallerErrors+`ALTER TABLE charity_reservations DROP COLUMN discount_basis_points;
DROP INDEX idx_request_logs_caller_error_started;
DROP TABLE companion_history_snapshot;
DROP TABLE companion_matches;
DROP TABLE companion_preferences;
DROP TABLE companion_program_versions;
DROP TABLE companion_programs;
UPDATE schema_state SET version=56`); err != nil {
		t.Fatal(err)
	}
}

//go:embed testdata/schema59_caller_errors.sql.txt
var schema59CallerErrors string

//go:embed testdata/schema59_games.sql.txt
var schema59Games string

func RestoreSchema59Fixture(t *testing.T, source *sql.DB) {
	t.Helper()
	restoreThrough(t, source, 59, nil)
}

func restoreSchema59(t *testing.T, source *sql.DB) {
	t.Helper()
	if _, err := source.ExecContext(t.Context(), schema59Games+schema59CallerErrors); err != nil {
		t.Fatal(err)
	}
}

const schema62RestoreSQL = `CREATE TEMP TABLE retained_compaction AS SELECT id,through_seq,details_before FROM credit_compaction;
DROP TABLE credit_compaction;
CREATE TABLE credit_compaction (
 id INTEGER PRIMARY KEY CHECK(id=1),
 through_seq INTEGER NOT NULL DEFAULT 0 CHECK(through_seq>=0),
 details_before INTEGER NOT NULL DEFAULT 0 CHECK(details_before BETWEEN 0 AND 253402300799),
 sweep_at INTEGER NOT NULL DEFAULT 0 CHECK(sweep_at BETWEEN 0 AND 253402300799),
 sweep_after_seq INTEGER NOT NULL DEFAULT 0 CHECK(sweep_after_seq>=0)
) STRICT;
INSERT INTO credit_compaction(id,through_seq,details_before) SELECT id,through_seq,details_before FROM retained_compaction;
DROP TABLE retained_compaction;
DROP TABLE game_likes_recorded_catalogs;
DROP INDEX idx_duel_slots_session;
DROP INDEX idx_image_tasks_upstream;
DROP INDEX idx_image_tasks_model;
DROP INDEX idx_image_refresh_upstream;
DROP INDEX idx_image_refresh_completed;
DROP INDEX idx_image_snapshot_upstream;
CREATE TABLE gateway_model_capabilities (
 id INTEGER PRIMARY KEY AUTOINCREMENT CHECK(id>0),
 base_url TEXT NOT NULL,
 model TEXT NOT NULL,
 policy_json TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9223372036854775807),
 updated_at INTEGER NOT NULL CHECK(typeof(updated_at)='integer' AND updated_at BETWEEN 0 AND 253402300799),
 UNIQUE(base_url,model)
);
CREATE TABLE gateway_model_capabilities_state (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 initialized_at INTEGER NOT NULL CHECK(typeof(initialized_at)='integer' AND initialized_at BETWEEN 0 AND 253402300799)
);
INSERT INTO gateway_model_capabilities_state(singleton,initialized_at) VALUES(1,0);
CREATE TRIGGER management_capture_gateway_model_capabilities_insert AFTER INSERT ON gateway_model_capabilities
WHEN EXISTS(SELECT 1 FROM management_capture_context)
BEGIN
 INSERT INTO management_capture_totals(event_id,kind,created) SELECT event_id,'gateway_model_capabilities',1 FROM management_capture_context WHERE id=1
 ON CONFLICT(event_id,kind) DO UPDATE SET created=created+1;
 UPDATE management_capture_totals SET omitted=omitted+1 WHERE event_id=(SELECT event_id FROM management_capture_context) AND kind='gateway_model_capabilities' AND (SELECT COUNT(*) FROM management_capture_rows WHERE event_id=management_capture_totals.event_id)>=256 AND NOT EXISTS(SELECT 1 FROM management_capture_rows WHERE event_id=management_capture_totals.event_id AND kind='gateway_model_capabilities' AND target_id=CAST(NEW.id AS TEXT));
 INSERT INTO management_capture_rows(event_id,kind,target_id,before_json,after_json,facts_json)
 SELECT event_id,'gateway_model_capabilities',CAST(NEW.id AS TEXT),NULL,json_object('$name',substr(COALESCE(CAST(NEW.model AS TEXT),''),1,512),'model',substr(CAST(NEW.model AS TEXT),1,512),'policy_json.adapter',CASE WHEN json_type(NEW.policy_json,'$.adapter') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(NEW.policy_json,'$.adapter') AS TEXT),1,512) ELSE NULL END,'policy_json.max_output_tokens',CASE WHEN json_type(NEW.policy_json,'$.max_output_tokens') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(NEW.policy_json,'$.max_output_tokens') AS TEXT),1,512) ELSE NULL END,'policy_json.storage',CASE WHEN json_type(NEW.policy_json,'$.storage') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(NEW.policy_json,'$.storage') AS TEXT),1,512) ELSE NULL END,'policy_json.cache',CASE WHEN json_type(NEW.policy_json,'$.cache') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(NEW.policy_json,'$.cache') AS TEXT),1,512) ELSE NULL END),json_patch('{}',json_object('policy_json',CASE WHEN 1 THEN 'updated' ELSE NULL END,'base_url',CASE WHEN 1 THEN 'updated' ELSE NULL END)) FROM management_capture_context WHERE id=1
 AND ((SELECT COUNT(*) FROM management_capture_rows WHERE event_id=management_capture_context.event_id)<256 OR EXISTS(SELECT 1 FROM management_capture_rows WHERE event_id=management_capture_context.event_id AND kind='gateway_model_capabilities' AND target_id=CAST(NEW.id AS TEXT)))
 ON CONFLICT(event_id,kind,target_id) DO UPDATE SET after_json=excluded.after_json,facts_json=json_patch(facts_json,excluded.facts_json);
END;
CREATE TRIGGER management_capture_gateway_model_capabilities_update BEFORE UPDATE ON gateway_model_capabilities
WHEN EXISTS(SELECT 1 FROM management_capture_context)
BEGIN
 INSERT INTO management_capture_totals(event_id,kind,updated) SELECT event_id,'gateway_model_capabilities',1 FROM management_capture_context WHERE id=1 AND (OLD.base_url IS NOT NEW.base_url OR OLD.model IS NOT NEW.model OR OLD.policy_json IS NOT NEW.policy_json)
 ON CONFLICT(event_id,kind) DO UPDATE SET updated=updated+1;
 UPDATE management_capture_totals SET omitted=omitted+1 WHERE event_id=(SELECT event_id FROM management_capture_context) AND kind='gateway_model_capabilities' AND (OLD.base_url IS NOT NEW.base_url OR OLD.model IS NOT NEW.model OR OLD.policy_json IS NOT NEW.policy_json) AND (SELECT COUNT(*) FROM management_capture_rows WHERE event_id=management_capture_totals.event_id)>=256 AND NOT EXISTS(SELECT 1 FROM management_capture_rows WHERE event_id=management_capture_totals.event_id AND kind='gateway_model_capabilities' AND target_id=CAST(NEW.id AS TEXT));
 INSERT INTO management_capture_rows(event_id,kind,target_id,before_json,after_json,facts_json)
 SELECT event_id,'gateway_model_capabilities',CAST(NEW.id AS TEXT),json_object('$name',substr(COALESCE(CAST(OLD.model AS TEXT),''),1,512),'model',substr(CAST(OLD.model AS TEXT),1,512),'policy_json.adapter',CASE WHEN json_type(OLD.policy_json,'$.adapter') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(OLD.policy_json,'$.adapter') AS TEXT),1,512) ELSE NULL END,'policy_json.max_output_tokens',CASE WHEN json_type(OLD.policy_json,'$.max_output_tokens') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(OLD.policy_json,'$.max_output_tokens') AS TEXT),1,512) ELSE NULL END,'policy_json.storage',CASE WHEN json_type(OLD.policy_json,'$.storage') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(OLD.policy_json,'$.storage') AS TEXT),1,512) ELSE NULL END,'policy_json.cache',CASE WHEN json_type(OLD.policy_json,'$.cache') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(OLD.policy_json,'$.cache') AS TEXT),1,512) ELSE NULL END),json_object('$name',substr(COALESCE(CAST(NEW.model AS TEXT),''),1,512),'model',substr(CAST(NEW.model AS TEXT),1,512),'policy_json.adapter',CASE WHEN json_type(NEW.policy_json,'$.adapter') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(NEW.policy_json,'$.adapter') AS TEXT),1,512) ELSE NULL END,'policy_json.max_output_tokens',CASE WHEN json_type(NEW.policy_json,'$.max_output_tokens') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(NEW.policy_json,'$.max_output_tokens') AS TEXT),1,512) ELSE NULL END,'policy_json.storage',CASE WHEN json_type(NEW.policy_json,'$.storage') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(NEW.policy_json,'$.storage') AS TEXT),1,512) ELSE NULL END,'policy_json.cache',CASE WHEN json_type(NEW.policy_json,'$.cache') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(NEW.policy_json,'$.cache') AS TEXT),1,512) ELSE NULL END),json_patch('{}',json_object('policy_json',CASE WHEN CASE WHEN json_valid(OLD.policy_json) AND json_valid(NEW.policy_json) THEN json_remove(OLD.policy_json,'$.revision','$.expected_revision') IS NOT json_remove(NEW.policy_json,'$.revision','$.expected_revision') ELSE OLD.policy_json IS NOT NEW.policy_json END THEN 'updated' ELSE NULL END,'base_url',CASE WHEN OLD.base_url IS NOT NEW.base_url THEN 'updated' ELSE NULL END)) FROM management_capture_context WHERE id=1
 AND ((SELECT COUNT(*) FROM management_capture_rows WHERE event_id=management_capture_context.event_id)<256 OR EXISTS(SELECT 1 FROM management_capture_rows WHERE event_id=management_capture_context.event_id AND kind='gateway_model_capabilities' AND target_id=CAST(NEW.id AS TEXT)))
 ON CONFLICT(event_id,kind,target_id) DO UPDATE SET after_json=excluded.after_json,facts_json=json_patch(facts_json,excluded.facts_json);
END;
CREATE TRIGGER management_capture_gateway_model_capabilities_delete BEFORE DELETE ON gateway_model_capabilities
WHEN EXISTS(SELECT 1 FROM management_capture_context)
BEGIN
 INSERT INTO management_capture_totals(event_id,kind,deleted) SELECT event_id,'gateway_model_capabilities',1 FROM management_capture_context WHERE id=1
 ON CONFLICT(event_id,kind) DO UPDATE SET deleted=deleted+1;
 UPDATE management_capture_totals SET omitted=omitted+1 WHERE event_id=(SELECT event_id FROM management_capture_context) AND kind='gateway_model_capabilities' AND (SELECT COUNT(*) FROM management_capture_rows WHERE event_id=management_capture_totals.event_id)>=256 AND NOT EXISTS(SELECT 1 FROM management_capture_rows WHERE event_id=management_capture_totals.event_id AND kind='gateway_model_capabilities' AND target_id=CAST(OLD.id AS TEXT));
 INSERT INTO management_capture_rows(event_id,kind,target_id,before_json,after_json,facts_json)
 SELECT event_id,'gateway_model_capabilities',CAST(OLD.id AS TEXT),json_object('$name',substr(COALESCE(CAST(OLD.model AS TEXT),''),1,512),'model',substr(CAST(OLD.model AS TEXT),1,512),'policy_json.adapter',CASE WHEN json_type(OLD.policy_json,'$.adapter') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(OLD.policy_json,'$.adapter') AS TEXT),1,512) ELSE NULL END,'policy_json.max_output_tokens',CASE WHEN json_type(OLD.policy_json,'$.max_output_tokens') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(OLD.policy_json,'$.max_output_tokens') AS TEXT),1,512) ELSE NULL END,'policy_json.storage',CASE WHEN json_type(OLD.policy_json,'$.storage') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(OLD.policy_json,'$.storage') AS TEXT),1,512) ELSE NULL END,'policy_json.cache',CASE WHEN json_type(OLD.policy_json,'$.cache') IN ('text','integer','real','true','false') THEN substr(CAST(json_extract(OLD.policy_json,'$.cache') AS TEXT),1,512) ELSE NULL END),NULL,json_patch('{}',json_object('policy_json',CASE WHEN 1 THEN 'updated' ELSE NULL END,'base_url',CASE WHEN 1 THEN 'updated' ELSE NULL END)) FROM management_capture_context WHERE id=1
 AND ((SELECT COUNT(*) FROM management_capture_rows WHERE event_id=management_capture_context.event_id)<256 OR EXISTS(SELECT 1 FROM management_capture_rows WHERE event_id=management_capture_context.event_id AND kind='gateway_model_capabilities' AND target_id=CAST(OLD.id AS TEXT)))
 ON CONFLICT(event_id,kind,target_id) DO UPDATE SET after_json=excluded.after_json,facts_json=json_patch(facts_json,excluded.facts_json);
END;
ALTER TABLE whale_haven_visits DROP COLUMN chazuke_eaten_grams;
DELETE FROM site_config WHERE key GLOB 'game_bluewhale_*' AND key NOT IN ('game_bluewhale_enabled','game_bluewhale_price_milli','game_bluewhale_express_first_reward_milli','game_bluewhale_voyage_first_reward_milli');
ALTER TABLE game_rank_counters DROP COLUMN bluewhale_rank_seq;
DROP TABLE game_bluewhale_bests;
DROP TABLE game_bluewhale_sessions;
CREATE TABLE game_bluewhale_sessions (
 id TEXT PRIMARY KEY NOT NULL CHECK(length(id)=25 AND substr(id,1,3)='bw_' AND substr(id,4) NOT GLOB '*[^A-Za-z0-9_-]*' AND substr(id,-1,1) IN ('A','Q','g','w')),
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 mode TEXT NOT NULL CHECK(mode IN ('express','voyage')),
 seed INTEGER NOT NULL CHECK(seed BETWEEN 0 AND 4294967295),
 status TEXT NOT NULL CHECK(status IN ('playing','completed','returned','failed','abandoned','cancelled')),
 price_milli INTEGER NOT NULL CHECK(price_milli BETWEEN 0 AND 9000000000000000),
 general_paid_milli INTEGER NOT NULL CHECK(general_paid_milli BETWEEN 0 AND price_milli),
 game_paid_milli INTEGER NOT NULL CHECK(game_paid_milli BETWEEN 0 AND price_milli),
 first_reward_milli INTEGER NOT NULL CHECK(first_reward_milli BETWEEN 0 AND 9000000000000000),
 first_clear INTEGER NOT NULL DEFAULT 0 CHECK(first_clear IN (0,1)),
 reward_milli INTEGER NOT NULL DEFAULT 0 CHECK(reward_milli BETWEEN 0 AND first_reward_milli),
 score INTEGER NOT NULL DEFAULT 0 CHECK(score>=0),
 entry_operation_id TEXT,
 terminal_operation_id TEXT,
 ledger_rows_remaining BLOB NOT NULL CHECK(ledger_rows_remaining IN (zeroblob(16),X'00000000000000000000000000000001')),
 last_request_hash BLOB CHECK(last_request_hash IS NULL OR length(last_request_hash)=32),
 created_at INTEGER NOT NULL CHECK(created_at BETWEEN 0 AND 253402300799),
 expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
 terminal_at INTEGER,
 CHECK(general_paid_milli+game_paid_milli=price_milli),
 CHECK((status='playing' AND terminal_at IS NULL AND first_clear=0 AND reward_milli=0 AND score=0)
    OR (status<>'playing' AND terminal_at IS NOT NULL AND terminal_at>=created_at AND ledger_rows_remaining=zeroblob(16))),
 CHECK(first_clear=0 OR status='completed'),
 CHECK(reward_milli=0 OR first_clear=1)
) STRICT;
CREATE UNIQUE INDEX idx_bluewhale_active_user ON game_bluewhale_sessions(user_id) WHERE status='playing';
CREATE INDEX idx_bluewhale_user_history ON game_bluewhale_sessions(user_id,created_at DESC,id DESC);
CREATE INDEX idx_bluewhale_expiry ON game_bluewhale_sessions(expires_at,id) WHERE status='playing';
CREATE INDEX idx_bluewhale_retention ON game_bluewhale_sessions(terminal_at,id) WHERE terminal_at IS NOT NULL;
CREATE TABLE game_bluewhale_bests (
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 mode TEXT NOT NULL CHECK(mode IN ('express','voyage')),
 score INTEGER NOT NULL CHECK(score>=0),
 achieved_at INTEGER NOT NULL CHECK(achieved_at BETWEEN 0 AND 253402300799),
 PRIMARY KEY(user_id,mode)
) STRICT;
CREATE INDEX idx_bluewhale_rank ON game_bluewhale_bests(mode,score DESC,achieved_at,user_id);
UPDATE schema_state SET version=62, release='v1.5.0';`

type fixtureEdit struct {
	sql  string
	rows int64
}

// Edit the definitions for one historical layout together. Reset SQLite's
// schema cache once, before any data writes that need the restored checks.
func restoreReleasedChecks(t *testing.T, d *sql.DB, edits []fixtureEdit, after string) {
	t.Helper()
	ctx := t.Context()
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	var cookie int32
	if err := tx.QueryRowContext(ctx, "PRAGMA schema_version").Scan(&cookie); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, "PRAGMA writable_schema=ON"); err != nil {
		t.Fatal(err)
	}
	defer tx.Exec("PRAGMA writable_schema=RESET")
	for _, edit := range edits {
		result, err := tx.ExecContext(ctx, edit.sql)
		if err != nil {
			t.Fatal(err)
		}
		if n, err := result.RowsAffected(); err != nil || n != edit.rows {
			t.Fatalf("restoring fixture definitions: expected %d rows, got %d (%v): %s", edit.rows, n, err, edit.sql)
		}
	}
	if _, err := tx.ExecContext(ctx, fmt.Sprintf("PRAGMA schema_version=%d", cookie+1)); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, "PRAGMA writable_schema=RESET;"+after); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

// Reconstruct the released table around any synthetic observations the
// fixture seeded before reverting the schema. The service has no such path.
func restoreReleasedRiskMinutes(t *testing.T, d *sql.DB) {
	t.Helper()
	ctx := t.Context()
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `
DROP TRIGGER risk_minute_full;
DROP TRIGGER risk_minute_insert;
DROP TRIGGER risk_minute_delete;
DROP TABLE risk_minute_capacity;
CREATE TEMP TABLE saved_risk_minutes AS SELECT * FROM risk_audit_minutes;
DROP TABLE risk_audit_minutes;
CREATE TABLE risk_audit_minutes (
 epoch TEXT NOT NULL CHECK(length(epoch) BETWEEN 1 AND 64),
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 minute INTEGER NOT NULL CHECK(minute>=0 AND minute%60=0),
 call_kind TEXT NOT NULL CHECK(call_kind IN ('total','self','charity','unclassified')),
 rpm_committed INTEGER NOT NULL DEFAULT 0 CHECK(rpm_committed>=0),
 rpm_released INTEGER NOT NULL DEFAULT 0 CHECK(rpm_released>=0),
 rpm_pending INTEGER NOT NULL DEFAULT 0 CHECK(rpm_pending>=0),
 rpm_denied INTEGER NOT NULL DEFAULT 0 CHECK(rpm_denied>=0),
 concurrency_denied INTEGER NOT NULL DEFAULT 0 CHECK(concurrency_denied>=0),
 occupancy_millis INTEGER NOT NULL DEFAULT 0 CHECK(occupancy_millis>=0),
 peak INTEGER NOT NULL DEFAULT 0 CHECK(peak>=0),
 rpm_limit INTEGER,
 concurrency_limit INTEGER,
 coverage INTEGER NOT NULL DEFAULT 0 CHECK(coverage>=0),
 config_revision INTEGER NOT NULL CHECK(config_revision>=1),
 updated_at INTEGER NOT NULL CHECK(updated_at>=minute), saturation_micros_millis INTEGER CHECK(saturation_micros_millis IS NULL OR (typeof(saturation_micros_millis)='integer' AND saturation_micros_millis BETWEEN 0 AND 60000000000)),
 PRIMARY KEY(epoch,user_id,minute,call_kind),
 CHECK(rpm_limit IS NULL OR rpm_limit>0),
 CHECK(concurrency_limit IS NULL OR concurrency_limit>0)
) STRICT;
CREATE INDEX idx_risk_minutes_user_time ON risk_audit_minutes(user_id,minute,call_kind);
CREATE INDEX idx_risk_minutes_retention ON risk_audit_minutes(minute,user_id);
`); err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"total", "self", "charity", "unclassified"} {
		rows, err := tx.QueryContext(ctx, "SELECT epoch,user_id,minute,"+kind+","+kind+"_updated_at FROM saved_risk_minutes WHERE "+kind+" IS NOT NULL")
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var epoch string
			var user, minute, at int64
			var raw []byte
			if err := rows.Scan(&epoch, &user, &minute, &raw, &at); err != nil {
				t.Fatal(err)
			}
			values, err := minutestore.Decode(raw)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO risk_audit_minutes(epoch,user_id,minute,call_kind,
 rpm_committed,rpm_released,rpm_pending,rpm_denied,concurrency_denied,occupancy_millis,peak,
 rpm_limit,concurrency_limit,coverage,config_revision,updated_at,saturation_micros_millis)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,nullif(?,0),nullif(?,0),?,?,?,?)`, epoch, user, minute, kind,
				values.RPMCommitted, values.RPMReleased, values.RPMPending, values.RPMDenied, values.ConcurrencyDenied,
				values.OccupancyMillis, values.Peak, values.RPMLimit, values.ConcurrencyLimit, values.Coverage,
				values.ConfigRevision, at, values.SaturationMicrosMillis); err != nil {
				t.Fatal(err)
			}
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		if err := rows.Close(); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = tx.ExecContext(ctx, "DROP TABLE saved_risk_minutes"); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

// RestoreSchema65Fixture reconstructs a v1.6.1 database, including existing rows.
func RestoreSchema65Fixture(t *testing.T, source *sql.DB) {
	t.Helper()
	_, err := source.ExecContext(t.Context(), `
DROP INDEX idx_request_logs_user_model;
DROP INDEX idx_request_logs_predispatch;
DROP INDEX idx_request_logs_non200;
DROP INDEX idx_request_logs_started;
DROP INDEX idx_request_logs_user_started;
CREATE INDEX idx_request_logs_started ON request_logs(started_at,id);
CREATE INDEX idx_request_logs_user_started ON request_logs(user_id,started_at,id,completed_at,caller_status,caller_error_code);
ALTER TABLE request_logs DROP COLUMN ignored_sampling;
ALTER TABLE request_attempt_service_facts DROP COLUMN ignored_sampling;
ALTER TABLE dispatch_claim_targets DROP COLUMN ignored_sampling;
ALTER TABLE charity_models DROP COLUMN auto_ignore_unsupported_parameters;
ALTER TABLE models DROP COLUMN auto_ignore_unsupported_parameters;
UPDATE schema_state SET version=65,release='v1.6.1' WHERE id=1;`)
	if err != nil {
		t.Fatal(err)
	}
}

// RestoreSchema64Fixture reconstructs the v1.6.0 layout on a synthetic database.
func RestoreSchema64Fixture(t *testing.T, source *sql.DB) {
	t.Helper()
	restoreThrough(t, source, 64, nil)
}

func restoreSchema64(t *testing.T, source *sql.DB) {
	t.Helper()
	restoreReleasedChecks(t, source, []fixtureEdit{{
		`UPDATE sqlite_schema SET sql=replace(sql,'engine_version IN (1,2,3,4)','engine_version IN (1,2,3)')
		WHERE type='table' AND name='fatfish_level_versions' AND instr(sql,'engine_version IN (1,2,3,4)')>0`, 1,
	}}, "UPDATE schema_state SET version=64,release='v1.6.0' WHERE id=1")
}

// RestoreSchema63Fixture reconstructs the v1.5.1 layout on a synthetic database.
func RestoreSchema63Fixture(t *testing.T, source *sql.DB) {
	t.Helper()
	restoreThrough(t, source, 63, nil)
}

func restoreSchema63(t *testing.T, source *sql.DB) {
	t.Helper()
	restoreReleasedRiskMinutes(t, source)
	if _, err := source.ExecContext(t.Context(), `
DROP TRIGGER charity_request_insert;
DROP TRIGGER charity_request_link;
DROP TRIGGER charity_request_delete;
DROP TRIGGER charity_request_rename;
DROP INDEX idx_logical_requests_retention;
DROP INDEX idx_logical_requests_state;
DROP INDEX idx_dispatch_claims_due;
DROP INDEX idx_dispatch_claims_secret;
DROP INDEX idx_credit_operations_source;
DROP INDEX idx_dispatch_service_health_live;
DROP INDEX idx_donation_usage_key_state;
DROP INDEX idx_idempotency_recovery;
DROP INDEX idx_charity_reservations_retention;
DROP INDEX idx_donation_usage_retention;
DROP INDEX idx_dispatch_claims_donation;
DROP INDEX idx_ai_clears_operation;
DROP INDEX idx_credit_accounts_user;
DROP INDEX idx_blackjack_entry_session;
DROP INDEX idx_blackjack_entry_retention;
DROP INDEX idx_fishing_best_outcome;
DROP INDEX idx_charity_dispatch_personal_model;
DROP TRIGGER dispatch_service_health_origin_guard;
DROP TRIGGER dispatch_service_health_fold_guard;
ALTER TABLE donation_usage_reservations RENAME TO compact_donation_usage;
`+fixtureddl.ReleasedDonationUsage+`
INSERT INTO donation_usage_reservations (
    rowid,claim_id,donation_key_id,streak_generation,claim_seq,price_reserved_milli,
    price_actual_milli,reward_actual_milli,calls_reserved,calls_actual,tokens_reserved,
    tokens_actual,protocol_success,usage_unknown,state,created_at,finalized_at,
    input_tokens_reserved,output_tokens_reserved,input_tokens_actual,output_tokens_actual,
    streak_disposition,failure_origin,pricing_details,upstream_model_id
)
SELECT receipt_row,
    claim_id,donation_key_id,streak_generation,claim_seq,price_reserved_milli,
    price_actual_milli,reward_actual_milli,calls_reserved,calls_actual,tokens_reserved,
    tokens_actual,protocol_success,usage_unknown,state,created_at,finalized_at,
    input_tokens_reserved,output_tokens_reserved,input_tokens_actual,output_tokens_actual,
    streak_disposition,failure_origin,pricing_details,upstream_model_id
FROM compact_donation_usage;
DROP TABLE compact_donation_usage;
`+donorreceipt.Guards+`
CREATE UNIQUE INDEX idx_credit_accounts_user ON credit_accounts(user_id,asset_type) WHERE kind='user';
CREATE INDEX idx_blackjack_entry_session ON game_blackjack_entries(session_id,seat_no,ordinal);
CREATE INDEX idx_blackjack_entry_retention ON game_blackjack_entries(resolved_at,ordinal) WHERE resolved_at IS NOT NULL;
CREATE INDEX idx_checkins_user_day ON checkins(user_id,site_day);
CREATE INDEX idx_checkins_operation ON checkins(operation_id);
CREATE INDEX idx_models_user_fullname ON models(user_id,full_name);
CREATE INDEX idx_welfare_claims_user_day ON welfare_claims(user_id,site_day);
CREATE INDEX idx_dispatch_claims_request ON dispatch_claims(logical_request_id,attempt_seq);
CREATE INDEX idx_request_attempts_log_seq ON request_attempts(request_log_id,attempt_seq);
CREATE INDEX idx_request_attempts_started ON request_attempts(started_at);
CREATE INDEX idx_request_attempts_retention ON request_attempts(completed_at,request_log_id,attempt_seq) WHERE completed_at IS NOT NULL;
CREATE INDEX idx_charity_reservations_state ON charity_reservations(state,created_at,id);
CREATE INDEX idx_credit_operations_created ON credit_operations(created_at,ledger_seq);
CREATE INDEX idx_credit_operations_history ON credit_operations(id,ledger_seq,created_at,kind);
CREATE INDEX idx_logical_requests_state ON logical_requests(state,created_at,id);
CREATE INDEX idx_dispatch_claims_due ON dispatch_claims(state,claim_now,id);
CREATE INDEX idx_dispatch_claims_secret ON dispatch_claims(secret_ref_id,state);
CREATE INDEX idx_credit_operations_source ON credit_operations(source_type,source_id,source_seq);
CREATE INDEX idx_dispatch_service_health_live ON dispatch_service_health(health_id,claim_id);
CREATE INDEX idx_donation_usage_key_state ON donation_usage_reservations(donation_key_id,state,claim_seq);
CREATE INDEX idx_idempotency_recovery ON idempotency_records(state,expires_at,scope,actor_scope_hash,key_hash);
CREATE INDEX idx_charity_reservations_retention ON charity_reservations(finalized_at,logical_request_id) WHERE state IN ('committed','released');
CREATE INDEX idx_donation_usage_retention ON donation_usage_reservations(finalized_at,claim_id) WHERE state IN ('committed','released');
`); err != nil {
		t.Fatal(err)
	}
	if _, err := source.ExecContext(t.Context(), `DROP TRIGGER credit_operation_assets_insert;
DROP TRIGGER credit_operation_assets_delete;
DROP TABLE credit_operation_assets;
`+fixtureddl.CreditOperationAssetsSQL+`
DROP TABLE credit_fund_allocations;
DROP TABLE credit_fund;
DROP INDEX idx_whale_receipts_time;
CREATE INDEX idx_whale_receipts_time ON whale_haven_receipts(user_id,created_at);
DROP INDEX idx_reward_claims_progress;
DROP INDEX idx_reward_claims_work;
CREATE INDEX idx_reward_claims_work ON reward_claims(status,id);
DROP TABLE audience_days;
DROP TABLE audience_members;
DROP TABLE audience_clock;
DROP TRIGGER dispatch_posted_reward_insert;
DROP TRIGGER dispatch_posted_reward_update;
DROP VIEW discord_frozen_users;
DROP TABLE discord_access_checks;
INSERT INTO site_config(key) VALUES('discord_guild_id'), ('discord_role_id');
DELETE FROM site_config WHERE key='discord_access_rules' OR key GLOB 'game_bluewhale_*_first_reward_a1[147]_milli';
DROP TRIGGER credit_wallet_history_insert;
DROP TRIGGER credit_wallet_history_delete;
DROP TABLE credit_wallet_history;
CREATE INDEX idx_credit_entries_history ON credit_entries(account_id,operation_id,line_no,delta_sign) WHERE account_kind_snapshot='user' AND delta_sign<>0;
DROP TABLE user_foreground_languages;
ALTER TABLE game_bluewhale_sessions DROP COLUMN closure_reason;
ALTER TABLE economy_audit_buckets DROP COLUMN platform_out;
ALTER TABLE economy_audit_buckets DROP COLUMN platform_in;
UPDATE schema_state SET version=63,release='v1.5.1'`); err != nil {
		t.Fatal(err)
	}
	restoreReleasedChecks(t, source, []fixtureEdit{
		{`UPDATE sqlite_schema SET sql=
replace(replace(sql,'CHECK(kind IN (''user'',''external'') OR (kind=''platform'' AND code=''platform'') OR balance_sign IN (0,1))','CHECK(kind IN (''user'',''external'') OR balance_sign IN (0,1))'),
'CHECK(account_kind_snapshot<>''pool'' OR balance_after_sign IN (0,1))','CHECK(account_kind_snapshot NOT IN (''pool'',''platform'') OR balance_after_sign IN (0,1))')
WHERE type='table' AND name IN ('credit_accounts','credit_entries')`, 2},
		{`UPDATE sqlite_schema SET sql=replace(sql,
 'a.kind=''platform'' AND a.code=''platform''','a.kind=''external'' AND a.code=''external''')
WHERE type='trigger' AND name='activity_loan_operation_insert'`, 1},
		{`UPDATE sqlite_schema SET sql=replace(sql,',''risk_minute_capacity''','')
WHERE type='table' AND name='admin_alerts'`, 1},
		{`UPDATE sqlite_schema SET sql=replace(sql,
 'logical_request_id TEXT NOT NULL UNIQUE CHECK(length(logical_request_id)',
 'logical_request_id TEXT NOT NULL UNIQUE REFERENCES logical_requests(id) ON DELETE CASCADE CHECK(length(logical_request_id)')
WHERE type='table' AND name='charity_reservations'`, 1},
		{`UPDATE sqlite_schema SET sql=replace(sql,
 'donor_reward_state=''posted'' AND donor_reward_actual_milli>0)',
 'donor_reward_state=''posted'' AND donor_reward_actual_milli>0 AND receiver_user_id IS NOT NULL)')
WHERE type='table' AND name='dispatch_claims'`, 1},
		{`UPDATE sqlite_schema SET sql=
 replace(replace(replace(sql,'challenge BETWEEN 0 AND 20','challenge BETWEEN 0 AND 10'),
 'lane BETWEEN -1 AND 20','lane BETWEEN -1 AND 10'),
 'neg_challenge BETWEEN -20 AND 0','neg_challenge BETWEEN -10 AND 0')
 WHERE type='table' AND name IN ('game_bluewhale_sessions','game_bluewhale_bests')`, 2},
	}, "")
}

// RestoreSchema62Fixture reinstates the released v1.5.0 layout around test data.
func RestoreSchema62Fixture(t *testing.T, source *sql.DB) {
	t.Helper()
	restoreThrough(t, source, 62, nil)
}

func restoreSchema62(t *testing.T, source *sql.DB) {
	t.Helper()
	restoreReleasedChecks(t, source, []fixtureEdit{{`UPDATE sqlite_schema SET sql=replace(sql,'''default''','''legacy''')
 WHERE type='table' AND name IN ('endpoints','model_binding_targets','charity_binding_targets') AND instr(sql,'''default''')>0`, 3}}, ` UPDATE endpoints SET capability_origin='legacy' WHERE capability_origin='default';
 UPDATE model_binding_targets SET selection_origin='legacy' WHERE selection_origin='default';
 UPDATE charity_binding_targets SET selection_origin='legacy' WHERE selection_origin='default';`)
	var catalog, objects string
	if err := source.QueryRowContext(t.Context(), `SELECT
 (SELECT replace(sql,'CASE source_type WHEN ''automatic'' THEN length(CAST(provider AS BLOB))<=1048576 ELSE length(provider)<=128 END','length(provider) BETWEEN 0 AND 128') FROM sqlite_schema WHERE name='model_catalog_entries'),
 (SELECT group_concat(sql,';' ORDER BY type,name) FROM sqlite_schema WHERE tbl_name='model_catalog_entries' AND type IN ('trigger','index') AND sql IS NOT NULL)`).Scan(&catalog, &objects); err != nil {
		t.Fatalf("read model catalog fixture definition: %v", err)
	}
	if _, err := source.ExecContext(t.Context(), `CREATE TEMP TABLE saved_catalog AS SELECT * FROM model_catalog_entries;
CREATE TEMP TABLE saved_catalog_sequence AS SELECT name,seq FROM sqlite_sequence WHERE name='model_catalog_entries';
DROP TABLE model_catalog_entries;`+catalog+`;
INSERT INTO model_catalog_entries SELECT * FROM saved_catalog;
DELETE FROM sqlite_sequence WHERE name='model_catalog_entries';
INSERT INTO sqlite_sequence(name,seq) SELECT name,seq FROM saved_catalog_sequence;
DROP TABLE saved_catalog;
DROP TABLE saved_catalog_sequence;`+objects); err != nil {
		t.Fatal(err)
	}
	var triggers string
	if err := source.QueryRowContext(t.Context(), `SELECT group_concat(sql,';' ORDER BY name) FROM sqlite_schema
 WHERE type='trigger' AND tbl_name='image_model_capability_revisions'
 AND NOT EXISTS(SELECT 1 FROM image_model_capability_revisions)`).Scan(&triggers); err != nil {
		t.Fatalf("restore empty picture-book fixture: %v", err)
	}
	if _, err := source.ExecContext(t.Context(), `DROP TABLE image_model_capability_revisions;
CREATE TABLE image_model_capability_revisions (
 model_id TEXT NOT NULL REFERENCES image_activity_models(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL CHECK(revision>0),
 schema_version INTEGER NOT NULL CHECK(schema_version IN (1,2)),
 readiness TEXT NOT NULL CHECK(readiness IN ('legacy','pending','ready')),
 source_json TEXT NOT NULL CHECK(json_valid(source_json) AND json_type(source_json)='object' AND length(CAST(source_json AS BLOB))<=262144),
 manual_json TEXT NOT NULL CHECK(json_valid(manual_json) AND json_type(manual_json)='object' AND length(CAST(manual_json AS BLOB))<=262144),
 effective_json TEXT NOT NULL CHECK(json_valid(effective_json) AND json_type(effective_json)='object' AND length(CAST(effective_json AS BLOB))<=262144),
 candidate_hash BLOB CHECK(candidate_hash IS NULL OR length(candidate_hash)=32),
 created_at INTEGER NOT NULL CHECK(created_at BETWEEN 0 AND 253402300799),
 PRIMARY KEY(model_id,revision),
 CHECK((schema_version=1)=(readiness='legacy'))
) STRICT;`+triggers); err != nil {
		t.Fatal(err)
	}
	var retentionTriggers string
	if err := source.QueryRowContext(t.Context(), `SELECT group_concat('DROP TRIGGER '||name,';') FROM sqlite_schema WHERE type='trigger' AND name GLOB 'credit_retention_*'`).Scan(&retentionTriggers); err != nil {
		t.Fatal(err)
	}
	if _, err := source.ExecContext(t.Context(), retentionTriggers+";DROP TABLE credit_retention_work"); err != nil {
		t.Fatal(err)
	}
	if _, err := source.ExecContext(t.Context(), schema62RestoreSQL); err != nil {
		t.Fatal(err)
	}
}
