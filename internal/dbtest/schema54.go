package dbtest

import (
	"database/sql"
	_ "embed"
	"testing"
)

// RestoreSchema54Fixture reconstructs the released layout around synthetic
// in-flight work, so upgrade and settlement tests exercise the same source.
func RestoreSchema54Fixture(t *testing.T, source *sql.DB) {
	t.Helper()
	RestoreSchema55Fixture(t, source)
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
	RestoreSchema56Fixture(t, source)
	if _, err := source.ExecContext(t.Context(), `ALTER TABLE attendance_periods DROP COLUMN cover;
ALTER TABLE attendance_tiers DROP COLUMN featured;
UPDATE schema_state SET version=55`); err != nil {
		t.Fatal(err)
	}
}

//go:embed testdata/schema56_caller_errors.sql.txt
var schema56CallerErrors string

// RestoreSchema56Fixture reinstates the caller-error receipt DDL from v1.4.2.
func RestoreSchema56Fixture(t *testing.T, source *sql.DB) {
	t.Helper()
	RestoreSchema57Fixture(t, source)
	if _, err := source.ExecContext(t.Context(), schema56CallerErrors+"ALTER TABLE charity_reservations DROP COLUMN discount_basis_points; UPDATE schema_state SET version=56"); err != nil {
		t.Fatal(err)
	}
}

// RestoreSchema57Fixture reinstates the exact v1.4.3 development layout.
func RestoreSchema57Fixture(t *testing.T, source *sql.DB) {
	t.Helper()
	RestoreSchema58Fixture(t, source)
	if _, err := source.ExecContext(t.Context(), `DROP INDEX idx_request_logs_caller_error_started; UPDATE schema_state SET version=57`); err != nil {
		t.Fatal(err)
	}
}

// RestoreSchema58Fixture recreates the development schema preceding companions.
func RestoreSchema58Fixture(t *testing.T, source *sql.DB) {
	t.Helper()
	RestoreSchema59Fixture(t, source)
	RestoreSchema58GameCancellation(t, source)
	if _, err := source.ExecContext(t.Context(), `DROP TABLE companion_history_snapshot;
DROP TABLE companion_matches;
DROP TABLE companion_preferences;
DROP TABLE companion_program_versions;
DROP TABLE companion_programs;
UPDATE schema_state SET version=58`); err != nil {
		t.Fatal(err)
	}
}

//go:embed testdata/schema59_caller_errors.sql.txt
var schema59CallerErrors string

func RestoreSchema59Fixture(t *testing.T, source *sql.DB) {
	t.Helper()
	RestoreSchema60Fixture(t, source)
	if _, err := source.ExecContext(t.Context(), schema59CallerErrors); err != nil {
		t.Fatal(err)
	}
}

//go:embed schema61.sql.txt
var schema61SQL string

func RestoreSchema61Fixture(t *testing.T, source *sql.DB) {
	t.Helper()
	if _, err := source.ExecContext(t.Context(), schema61SQL); err != nil {
		t.Fatal(err)
	}
}

func RestoreSchema60Fixture(t *testing.T, source *sql.DB) {
	t.Helper()
	RestoreSchema61Fixture(t, source)
	if _, err := source.ExecContext(t.Context(), `DROP TABLE schema_state;
CREATE TABLE schema_state (
 id INTEGER PRIMARY KEY CHECK(id=1),
 version INTEGER NOT NULL CHECK(version>=1)
) STRICT;
INSERT INTO schema_state(id,version) VALUES(1,60)`); err != nil {
		t.Fatal(err)
	}
}
