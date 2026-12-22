package migration

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/dbtest"
	legacyddl "github.com/waiting-here/NonbiriAPI/scripts/migrations/v1.6.2/ddl"
)

func TestSchema65SamplingIsOptInAndLogHistoryIsNotReconstructed(t *testing.T) {
	ctx := t.Context()
	path, vault := bootstrapTestPath(t, "sampling.sqlite"), bootstrapTestVault(t)
	source, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer source.Close()
	database := source.DB()
	dbtest.RestoreSchema65Fixture(t, database)
	mustExec(t, database, `INSERT INTO users(id,discord_id,username,donation_credit_mag,total_requests,total_uncached_input_tokens,total_cache_write_input_tokens,total_cache_read_input_tokens,total_output_tokens,total_unknown_usage_requests,revision,created_at,updated_at)
 VALUES(91,'policy','policy',zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),zeroblob(16),1,1);
INSERT INTO models(user_id,provider,model,full_name,created_at,updated_at,revision) VALUES(91,'test','p','test/p',1,2,12);
INSERT INTO charity_models(provider,model,full_name,pricing_mode,created_at,updated_at,revision,excluded_request_fields)
 VALUES('test','c','[公益]test/c','per_request',1,2,9,'["top_p"]');`)
	requestID := "req_" + strings.Repeat("A", 22)
	mustExec(t, database, `INSERT INTO logical_requests(id,user_id,route_kind,model_snapshot,state,attempt_limit,caller_result_class,caller_status,
 accounting_state,settlement_destination,ledger_rows_remaining,created_at,terminal_at)
 VALUES(?,91,'openai_chat_completions','test/p','terminal',1,'success',200,'none','user',zeroblob(16),3,4)`, requestID)
	mustExec(t, database, `INSERT INTO request_logs(logical_request_id,user_id,model,started_at,completed_at,caller_result_class,caller_status,status_code,attempt_count)
 VALUES(?,91,'test/p',3,4,'success',200,200,1)`, requestID)
	assertRetainedManifest(t, database, legacyddl.Schema65ManifestHash)
	if err = source.Close(); err != nil {
		t.Fatal(err)
	}
	before := databaseChecksum(t, path)
	result, err := Run(ctx, path, vault, Options{})
	if err != nil || result.Status != "ready" || result.FatFishReset != nil || databaseChecksum(t, path) != before {
		t.Fatal("read-only audit", result, err)
	}
	interrupted, cancel := context.WithCancel(ctx)
	defer cancel()
	_, err = Run(interrupted, path, vault, Options{Apply: true, Progress: func(p Progress) {
		if p.Phase == "migration" && p.MigrationVersion == 66 && p.State == "completed" {
			cancel()
		}
	}})
	if !errors.Is(err, context.Canceled) {
		t.Fatal("expected interruption after rebuilding indexes", err)
	}
	if err = db.InspectContext(ctx, path, vault, func(_ context.Context, database *sql.DB) error {
		assertRetainedManifest(t, database, legacyddl.Schema65ManifestHash)
		var version int
		if err := database.QueryRow("SELECT version FROM schema_state").Scan(&version); err != nil || version != 65 {
			t.Fatal("version after rollback", version, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"converted", "current"} {
		result, err = Run(ctx, path, vault, Options{Apply: true})
		if err != nil || result.Status != want || result.FatFishReset != nil {
			t.Fatal(result, err)
		}
	}
	store, err := db.Open(path, vault)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	database = store.DB()
	assertRetainedManifest(t, database, db.PinnedGenerationTwoManifestHash)
	for _, query := range []string{
		"SELECT count(*) FROM models WHERE auto_ignore_unsupported_parameters=0 AND revision=12",
		`SELECT count(*) FROM charity_models WHERE auto_ignore_unsupported_parameters=0 AND revision=9 AND excluded_request_fields='["top_p"]'`,
		"SELECT count(*) FROM request_logs WHERE model='test/p' AND attempt_count=1 AND ignored_sampling IS NULL",
	} {
		var n int
		if err = database.QueryRow(query).Scan(&n); err != nil || n != 1 {
			t.Fatal(query, n, err)
		}
	}
	for _, bad := range []string{
		"UPDATE request_logs SET ignored_sampling=64",
		"UPDATE request_logs SET ignored_sampling=0.75",
		"UPDATE request_logs SET ignored_sampling=-2",
		"UPDATE models SET auto_ignore_unsupported_parameters=2",
		"UPDATE charity_models SET auto_ignore_unsupported_parameters=NULL",
	} {
		if _, err = database.Exec(bad); err == nil {
			t.Error("accepted invalid state", bad)
		}
	}
}
