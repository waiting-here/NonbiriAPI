package migration

import (
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	legacyddl "github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.0/ddl"
)

func TestRiskMinuteCapacityFromSchema63(t *testing.T) {
	path, vault := bootstrapTestPath(t, "risk.sqlite"), bootstrapTestVault(t)
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	dbtest.RestoreSchema63Fixture(t, store.DB())
	assertRetainedManifest(t, store.DB(), legacyddl.Schema63ManifestHash)
	mustExec(t, store.DB(), `INSERT INTO users(id,discord_id,username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
 VALUES(91,'risk-test','risk-test',zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),1,1);
 INSERT INTO risk_audit_minutes(epoch,user_id,minute,call_kind,rpm_committed,config_revision,updated_at)
 VALUES('old',91,60,'total',10,1,120),('old',91,60,'self',7,1,120);`)
	if err = store.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = Run(t.Context(), path, vault, Options{Apply: true}); err != nil {
		t.Fatal(err)
	}
	upgraded, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer upgraded.Close()
	var used, total int
	err = upgraded.DB().QueryRow(`SELECT rows_used,(SELECT sum(rpm_committed) FROM risk_audit_minutes)
 FROM risk_minute_capacity WHERE id=1`).Scan(&used, &total)
	if err != nil || used != 2 || total != 17 {
		t.Fatalf("existing summaries: count=%d, total=%d, err=%v", used, total, err)
	}
}
