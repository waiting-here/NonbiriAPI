package db

import (
	"database/sql"
	"strings"
	"testing"

	fixtureddl "github.com/waiting-here/NonbiriAPI/internal/dbtest/ddl"
	"github.com/waiting-here/NonbiriAPI/internal/secret"
)

var endpointKeyHistoryIndexes = []string{
	"idx_request_logs_endpoint_key", "idx_dispatch_claims_endpoint_key",
	"idx_report_targets_endpoint_key", "idx_donation_keys_endpoint_key",
}

func endpointKeyDeletePlan(t *testing.T, database *sql.DB, query string) string {
	t.Helper()
	rows, err := database.Query("EXPLAIN QUERY PLAN "+query, 1)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var details []string
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		details = append(details, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return strings.Join(details, "\n")
}

func assertEndpointKeyDeletionIndexes(t *testing.T, database *sql.DB) {
	t.Helper()
	plan := endpointKeyDeletePlan(t, database, "DELETE FROM endpoint_keys WHERE id=?")
	for _, index := range endpointKeyHistoryIndexes {
		if !strings.Contains(plan, index) {
			t.Fatalf("endpoint-key deletion does not use %s:\n%s", index, plan)
		}
	}
	if strings.Contains(plan, "SCAN ") {
		t.Fatalf("endpoint-key deletion scans unrelated rows:\n%s", plan)
	}
	// These tables are deleted by the key's cascades or deletion triggers.
	for _, query := range []string{
		"DELETE FROM endpoint_key_grant_revisions WHERE endpoint_key_id=?",
		"DELETE FROM model_binding_targets WHERE endpoint_key_id=?",
		"DELETE FROM charity_binding_targets WHERE donation_key_id=?",
		"DELETE FROM donation_service_health WHERE endpoint_key_id=?",
	} {
		plan := endpointKeyDeletePlan(t, database, query)
		if strings.Contains(plan, "SCAN ") {
			t.Fatalf("key deletion cascade scans unrelated rows (%s):\n%s", query, plan)
		}
	}
}

func TestEndpointKeyDeletionUsesHistoryIndexes(t *testing.T) {
	database := openGenerationTwoDDLForTest(t)
	defer database.Close()
	assertEndpointKeyDeletionIndexes(t, database)
}

func restoreSchema33LayoutForTest(t *testing.T, database *sql.DB) {
	t.Helper()
	for _, index := range endpointKeyHistoryIndexes {
		hostileMustExec(t, database, "DROP INDEX "+index)
	}
	assertRetainedManifest(t, database, fixtureddl.Schema33ManifestHash)
}

func seedEndpointKeyHistory(t *testing.T, database *sql.DB, vault *secret.Vault, marker byte) int64 {
	t.Helper()
	user := hostileInsertUser(t, database, string(marker), 0, 0)
	endpoint := hostileInsertEndpoint(t, database, user, "https://upstream.example/v1")
	contextID := hostileBlob16(marker)
	credentialContext, err := secret.NewGenerationTwoEndpointKeyContext(contextID)
	if err != nil {
		t.Fatal(err)
	}
	envelope, err := vault.SealForGenerationTwoContext([]byte("fixture-credential"), credentialContext)
	if err != nil {
		t.Fatal(err)
	}
	secretID := hostileMustLastID(t, hostileMustExec(t, database, `INSERT INTO endpoint_key_secrets(context_id,canonical_base_url,connector_type,encrypted_secret,created_at) VALUES(?,'https://upstream.example/v1','openai-compatible',?,0)`, contextID, envelope))
	key := hostileInsertEndpointKey(t, database, endpoint, secretID)
	request := hostileOIDVariant("req_", marker, 'Q')
	hostileInsertLogicalRequest(t, database, request, user, "openai_chat_completions", 2)
	log := hostileInsertRequestLog(t, database, request, user, "openai_chat_completions")
	hostileMustExec(t, database, "UPDATE request_logs SET endpoint_key_id=? WHERE id=?", key, log)
	for i, state := range []string{"committed", "released"} {
		claim := hostileOIDVariant("clm_", marker+byte(i), 'Q')
		var dispatchedAt any
		if state == "committed" {
			dispatchedAt = 1
		}
		hostileMustExec(t, database, `INSERT INTO dispatch_claims(id,logical_request_id,attempt_seq,purpose,endpoint_key_id,claim_now,state,dispatched_at,terminal_at,donor_reward_state,streak_disposition,failure_origin) VALUES(?,?,?,'self',?,0,?,?,2,'not_applicable','neutral','platform')`, claim, request, i+1, key, state, dispatchedAt)
		hostileInsertAttempt(t, database, claim, log, int64(i+1))
		hostileMustExec(t, database, "UPDATE request_attempts SET endpoint_key_id_snapshot=? WHERE claim_id=?", key, claim)
	}
	hostileMustExec(t, database, "UPDATE logical_requests SET state='terminal',caller_result_class='success',caller_status=200,terminal_at=2,ledger_rows_remaining=zeroblob(16) WHERE id=?", request)
	donation := hostileInsertDonation(t, database, user)
	donationKey := hostileInsertDonationKey(t, database, donation, key)
	hostileMustExec(t, database, "UPDATE donation_keys SET enabled=0,ended_at=2,ended_reason='member_removed',report_match_until=7776002,updated_at=2 WHERE id=?", donationKey)
	caseID := hostileOIDVariant("rpc_", marker, 'Q')
	hostileInsertReportCase(t, database, caseID, hostileBlob32(marker), "pending_review", "complete", 0)
	hostileMustExec(t, database, `INSERT INTO report_targets(id,case_id,target_seq,endpoint_key_id,source_endpoint_key_id,key_ref,connector_type,canonical_base_url,key_display_head,key_display_tail,state,discovered_version,created_at,updated_at) VALUES(?,?,0,?,?,?,'openai-compatible','https://upstream.example/v1','head','tail','protected',1,0,0)`, hostileOIDVariant("rpt_", marker, 'Q'), caseID, key, key, hostileBlob32(marker))
	return key
}

func endpointKeyHistoryDigests(t *testing.T, database *sql.DB) map[string]interactionTableDigest {
	t.Helper()
	manifest, err := readGenerationManifest(t.Context(), database)
	if err != nil {
		t.Fatal(err)
	}
	wanted := map[string]bool{"request_logs": true, "request_attempts": true, "dispatch_claims": true, "report_targets": true, "donation_keys": true, "endpoint_keys": true, "endpoint_key_grant_revisions": true, "endpoint_key_secrets": true, "credentials": true, "credential_versions": true}
	var selected generationManifest
	for _, table := range manifest.Tables {
		if wanted[table.Name] {
			selected.Tables = append(selected.Tables, table)
		}
	}
	return interactionTableDigests(t, database, selected)
}

func TestRetentionDeletionUsesReverseIndexes(t *testing.T) {
	database := openGenerationTwoDDLForTest(t)
	defer database.Close()
	for _, query := range []string{
		"DELETE FROM game_duel_sessions WHERE id=? AND state='terminal'",
		"DELETE FROM image_upstream_revisions WHERE revision=?",
		"DELETE FROM image_model_revisions WHERE model_id=? AND revision=1",
	} {
		plan := endpointKeyDeletePlan(t, database, query)
		// image_activity_state is the one-row current configuration.
		if strings.Contains(strings.ReplaceAll(plan, "SCAN image_activity_state", ""), "SCAN ") {
			t.Fatalf("retention scans unrelated rows (%s) %s", query, plan)
		}
	}
}
