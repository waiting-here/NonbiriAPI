package lifecycle

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/connectionstore"
	"github.com/waiting-here/NonbiriAPI/internal/connectionstore/testseed"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

func TestConnectionExportOwnsExactPublicVersionsAndHealth(t *testing.T) {
	fixture := newLifecycleTestFixture(t, 100)
	owner := seedLifecycleUser(t, fixture.store.DB(), "connections-owner", false, 1)
	other := seedLifecycleUser(t, fixture.store.DB(), "connections-other", false, 1)
	tx, err := fixture.store.DB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for _, user := range []int64{owner, other} {
		seedExportConnection(t, tx, user)
	}
	for _, item := range []struct {
		user  int64
		model string
		until int64
	}{{owner, "waiting", 101}, {owner, "another-wait", 102}, {owner, "expired-model", 100}, {other, "other-private-model", 150}} {
		_, err := tx.ExecContext(t.Context(), `INSERT INTO donation_service_model_cooldowns(health_id,upstream_model_id,reason,retry_at)
			SELECT h.id,?,'google_daily_requests',? FROM donation_service_health h JOIN donation_uses u ON u.id=h.use_id
			JOIN donation_keys k ON k.id=u.donation_key_id JOIN donations d ON d.id=k.donation_id WHERE d.user_id=?`, item.model, item.until, item.user)
		if err != nil {
			t.Fatal(err)
		}
	}
	out, err := exportConnections(t.Context(), tx, ExportRequest{UserID: owner, DecisionNow: 100, Limit: 10000})
	if err != nil {
		t.Fatal(err)
	}
	if len(out.Credentials) != 1 || len(out.CredentialVersions) != 1 || len(out.Grants) != 1 || len(out.DiscoverySources) != 1 || len(out.SourceRevisions) != 1 || len(out.BindingTargets) != 1 || len(out.NativeServiceEvidence) != 1 || len(out.DonationUses) != 3 {
		t.Fatalf("unexpected owner projection: %+v", out)
	}
	if out.CredentialVersions[0].CredentialVersion != "1" || out.Grants[0].GrantRevision != "1" || out.SourceRevisions[0].DiscoverySourceRevision != "1" || out.DiscoverySources[0].ResultGeneration != "2" {
		t.Fatal("public revisions changed")
	}
	if out.DiscoverySources[0].EndpointKeyID == nil || *out.DiscoverySources[0].EndpointKeyID != out.Grants[0].EndpointKeyID || out.DiscoverySources[0].LastSuccessAt == nil || *out.DiscoverySources[0].LastSuccessAt != 2 {
		t.Fatalf("catalog ownership or successful refresh timestamp missing: %+v", out.DiscoverySources[0])
	}
	if len(out.DonationUses[0].Health) != 1 || out.DonationUses[0].Health[0].FailureStreak != "2" || out.DonationUses[0].Health[0].BackoffRetryAt == nil || *out.DonationUses[0].Health[0].BackoffRetryAt != 20 {
		t.Fatalf("health: %+v", out.DonationUses[0])
	}
	waits := out.DonationUses[0].Health[0].ModelCooldowns
	if len(waits) != 2 || waits[0].UpstreamModelID != "another-wait" || waits[1] != (DonationModelCooldownExport{"waiting", "google_daily_requests", 101}) {
		t.Fatalf("active model waits for owner: %+v", waits)
	}
	body, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	for _, forbidden := range []string{"other-private-model", "expired-model", "secret_ref_id", "secret-sentinel", "fingerprint", "hmac", "context_id", "claim_id", "health_id", "next_claim_seq", "streak_generation"} {
		if strings.Contains(string(body), forbidden) {
			t.Fatalf("internal material exported: %s", forbidden)
		}
	}
	if _, err := exportConnections(t.Context(), tx, ExportRequest{UserID: owner, Limit: 6}); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("nested health did not consume collection bound: %v", err)
	}
	if _, err := exportConnections(t.Context(), tx, ExportRequest{UserID: owner, DecisionNow: 100, Limit: 8}); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("nested model waits did not consume collection bound: %v", err)
	}
}

func TestConnectionExportHealthFollowsTheApprovedCredential(t *testing.T) {
	f := newLifecycleTestFixture(t, 100)
	owner := seedLifecycleUser(t, f.store.DB(), "rotating-owner", false, 1)
	ctx := t.Context()
	tx, err := f.store.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	seedExportConnection(t, tx, owner)
	// Rotate the owner's personal grant. The donation still uses version 1
	// until the pending version is approved.
	for _, query := range []string{
		`INSERT INTO endpoint_key_secrets(context_id,encrypted_secret,key_body_review_hmac,created_at)
 VALUES(randomblob(16),'nbsec:v2:rotated',randomblob(32),4)`,
		`INSERT INTO credential_versions(credential_id,version,secret_ref_id,display_head,display_tail,created_at)
 SELECT id,2,(SELECT id FROM endpoint_key_secrets WHERE encrypted_secret='nbsec:v2:rotated'),'head','tail',4 FROM credentials`,
		`INSERT INTO endpoint_key_grant_revisions(endpoint_key_id,endpoint_id,owner_user_id,credential_id,credential_version_id,
 grant_revision,native_service_mask,rerank_format,report_fingerprint,origin,created_at)
 SELECT endpoint_key_id,endpoint_id,owner_user_id,credential_id,(SELECT id FROM credential_versions WHERE version=2),2,native_service_mask,rerank_format,
 randomblob(32),origin,4 FROM endpoint_key_grant_revisions WHERE grant_revision=1`,
		`DELETE FROM endpoint_key_discovery_sources`,
		`UPDATE credentials SET current_version_id=(SELECT id FROM credential_versions WHERE version=2),revision=2,updated_at=4`,
		`UPDATE endpoint_keys SET current_grant_revision_id=(SELECT id FROM endpoint_key_grant_revisions WHERE grant_revision=2),revision=2,updated_at=4`,
	} {
		if _, err := tx.ExecContext(ctx, query); err != nil {
			t.Fatal(err)
		}
	}
	var use, revision, grant int64
	if err := tx.QueryRowContext(ctx, `SELECT u.id,u.revision,k.current_grant_revision_id FROM donation_service_health h
 JOIN donation_uses u ON u.id=h.use_id JOIN endpoint_keys k ON k.id=h.endpoint_key_id`).Scan(&use, &revision, &grant); err != nil {
		t.Fatal(err)
	}
	pending, err := connectionstore.StagePendingUseRevisionTx(ctx, tx, connectionstore.StagePendingUseRevisionInput{
		UseID: use, ExpectedRevision: revision, GrantRevisionID: grant, Origin: connectionstore.UseOriginRotation, At: 5,
	})
	if err != nil {
		t.Fatalf("stage version 2 for use %d grant %d: %v", use, grant, err)
	}
	request := ExportRequest{UserID: owner, DecisionNow: 5, Limit: CollectionLimit}
	out, err := exportConnections(ctx, tx, request)
	if err != nil || len(out.DonationUses) != 3 || len(out.DonationUses[0].Health) != 1 || out.DonationUses[0].Health[0].CredentialVersion != "1" {
		t.Fatalf("pending rotation hid approved health: %+v %v", out.DonationUses, err)
	}
	if _, err := tx.ExecContext(ctx, "UPDATE donation_use_revisions SET review_state='approved',reviewed_at=6 WHERE id=?", pending.RevisionID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE donation_uses SET current_approved_revision_id=current_pending_revision_id,
 current_pending_revision_id=NULL,revision=revision+1,updated_at=6 WHERE id=?`, use); err != nil {
		t.Fatal(err)
	}
	// Keep the earlier failure streak in storage beside a fresh, healthy version.
	if _, err := tx.ExecContext(ctx, `INSERT INTO donation_service_health(use_id,endpoint_key_id,native_service_bit,credential_version_id,
 streak_generation,failure_streak,next_claim_seq,next_fold_seq,backoff_generation,backoff_episode,backoff_stage,updated_at)
 SELECT use_id,endpoint_key_id,native_service_bit,(SELECT credential_version_id FROM endpoint_key_grant_revisions WHERE id=?),
 streak_generation,zeroblob(16),zeroblob(16),zeroblob(16),1,0,0,6 FROM donation_service_health WHERE use_id=?`, grant, use); err != nil {
		t.Fatal(err)
	}
	request.DecisionNow = 6
	out, err = exportConnections(ctx, tx, request)
	if err != nil || len(out.DonationUses) != 3 || len(out.DonationUses[0].Revisions) != 2 || len(out.DonationUses[0].Health) != 1 ||
		out.DonationUses[0].Health[0].CredentialVersion != "2" || out.DonationUses[0].Health[0].FailureStreak != "0" {
		t.Fatalf("old health must not follow the new approval: %+v %v", out.DonationUses, err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func TestConnectionExportDonationWindow(t *testing.T) {
	f := newLifecycleTestFixture(t, 100)
	owner := seedLifecycleUser(t, f.store.DB(), "expired-owner", false, 1)
	ctx := t.Context()
	tx, err := f.store.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	seedExportConnection(t, tx, owner)
	var key int64
	if err := tx.QueryRowContext(ctx, "DELETE FROM donation_key_memberships RETURNING donation_key_id").Scan(&key); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE donation_keys SET enabled=0,ended_at=100,ended_reason='expired',
 report_match_until=100+7776000,updated_at=100 WHERE id=?`, key); err != nil {
		t.Fatal(err)
	}
	if err := connectionstore.EndDonationKeyUsesTx(ctx, tx, key, 100); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE donations SET status='expired',terminal_at=100,updated_at=100 WHERE user_id=?`, owner); err != nil {
		t.Fatal(err)
	}
	const deadline = 100 + 400*24*60*60
	out, err := exportConnections(ctx, tx, ExportRequest{UserID: owner, DecisionNow: deadline - 1, Limit: CollectionLimit})
	if err != nil || len(out.DonationUses) != 3 {
		t.Fatal(out.DonationUses, err)
	}
	for _, use := range out.DonationUses {
		if use.Enabled || use.ApprovedRevision != nil || len(use.Health) != 0 || len(use.Revisions) != 1 {
			t.Fatalf("ended service must keep history only: %+v", use)
		}
	}
	// The database still contains all three uses and their review history.
	// Neither may consume the owner's export budget at the exact deadline.
	out, err = exportConnections(ctx, tx, ExportRequest{UserID: owner, DecisionNow: deadline, Limit: 1})
	if err != nil || len(out.DonationUses) != 0 {
		t.Fatalf("expired uses in owner export: %+v %v", out.DonationUses, err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func seedExportConnection(t *testing.T, tx *sql.Tx, owner int64, rerankPath ...string) {
	t.Helper()
	execute := func(query string, args ...any) sql.Result {
		result, err := tx.ExecContext(t.Context(), query, args...)
		if err != nil {
			t.Fatal(err, query)
		}
		return result
	}
	endpointInput := testseed.EndpointInput{OwnerUserID: owner, Type: connectorcontract.TypeOpenAICompatible, BaseURL: "https://export.example/v1", At: 1}
	if len(rerankPath) > 0 {
		endpointInput.NativeServices, _ = connectorcontract.SupportedNativeServices(endpointInput.Type)
		endpointInput.RerankFormat = connectorcontract.RerankFormatGeneric
	}
	endpoint, err := testseed.InsertEndpointTx(t.Context(), tx, endpointInput)
	if err != nil {
		t.Fatal(err)
	}
	if len(rerankPath) > 0 {
		execute("UPDATE endpoints SET rerank_path=? WHERE id=?", rerankPath[0], endpoint)
	}
	secret := execute("INSERT INTO endpoint_key_secrets(context_id,encrypted_secret,key_body_review_hmac,created_at) VALUES(?,'nbsec:v2:secret-sentinel',?,1)", bytes.Repeat([]byte{byte(owner)}, 16), bytes.Repeat([]byte{byte(owner)}, 32))
	secretID, err := secret.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	key, err := testseed.InsertEndpointKeyTx(t.Context(), tx, testseed.KeyInput{EndpointID: endpoint, SecretRefID: secretID, Fingerprint: bytes.Repeat([]byte{byte(owner)}, 32), DisplayHead: "head", DisplayTail: "tail", At: 1})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := testseed.SeedDiscoveryCatalogTx(t.Context(), tx, testseed.DiscoveryCatalogInput{EndpointKeyID: key.KeyID, ListFormat: "openai", Models: []testseed.DiscoveryModel{{ID: "model"}}, At: 2}); err != nil {
		t.Fatal(err)
	}
	execute(`INSERT INTO discovery_source_keys(source_id,endpoint_key_id) SELECT source_id,endpoint_key_id FROM endpoint_key_discovery_sources WHERE endpoint_key_id=?`, key.KeyID)
	model := execute("INSERT INTO models(user_id,provider,model,full_name,created_at,updated_at) VALUES(?,'provider','model','provider/model',1,1)", owner)
	modelID, err := model.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := testseed.InsertModelBindingTx(t.Context(), tx, testseed.BindingInput{ModelID: modelID, KeyID: key.KeyID, UpstreamModelID: "model", At: 2}); err != nil {
		t.Fatal(err)
	}
	result := execute("INSERT INTO donations(user_id,status,revision,description,review_note,created_at,updated_at) VALUES(?,'pending',1,'','',1,1)", owner)
	donation, err := result.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	zero, one, two := make([]byte, 16), make([]byte, 16), make([]byte, 16)
	one[15] = 1
	two[15] = 2
	result = execute(`INSERT INTO donation_keys(donation_id,endpoint_key_id,display_head,display_tail,canonical_base_url,connector_type,price_used_mag,price_reserved_mag,calls_used,calls_reserved,tokens_used,tokens_reserved,failure_streak,streak_generation,next_claim_seq,next_fold_seq,safe_note,created_at,updated_at,source_endpoint_key_id,report_fingerprint)
 VALUES(?,?,'head','tail','https://export.example/v1','openai-compatible',?,?,?,?,?,?,?,?,?,?,'',1,1,?,?)`, donation, key.KeyID, zero, zero, zero, zero, zero, zero, zero, one, one, zero, key.KeyID, bytes.Repeat([]byte{byte(owner)}, 32))
	member, err := result.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	execute("INSERT INTO donation_key_memberships(endpoint_key_id,donation_id,donation_key_id,created_at) VALUES(?,?,?,1)", key.KeyID, donation, member)
	uses, err := testseed.SeedDonationUsesWithDiscoveryTx(t.Context(), tx, member, true, 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(rerankPath) > 0 {
		var useID, revision int64
		if err := tx.QueryRowContext(t.Context(), "SELECT id,revision FROM donation_uses WHERE donation_key_id=? AND native_service_bit=16384", member).Scan(&useID, &revision); err != nil {
			t.Fatal(err)
		}
		next, err := connectionstore.StagePendingUseRevisionTx(t.Context(), tx, connectionstore.StagePendingUseRevisionInput{UseID: useID, ExpectedRevision: revision, GrantRevisionID: key.GrantRevisionID, Origin: connectionstore.UseOriginServiceExpansion, At: 3})
		if err != nil {
			t.Fatal(err)
		}
		execute("UPDATE donation_use_revisions SET review_state='approved',reviewed_at=3 WHERE id=?", next.RevisionID)
		execute("UPDATE donation_uses SET current_approved_revision_id=?,current_pending_revision_id=NULL,rerank_path_override='/managed/reranks',revision=revision+1 WHERE id=?", next.RevisionID, useID)
	}
	execute(`INSERT INTO donation_service_health(use_id,endpoint_key_id,native_service_bit,credential_version_id,streak_generation,failure_streak,failure_disabled,next_claim_seq,next_fold_seq,retry_after_until,backoff_generation,backoff_episode,backoff_period,backoff_source,backoff_stage,backoff_retry_at,updated_at)
 VALUES(?,?,1,?,?,?,0,?,?,10,1,1,'day','builtin',1,20,3)`, uses[0], key.KeyID, key.CredentialVersionID, one, two, zero, zero)
}

func TestConnectionExportFieldSetsAreClosed(t *testing.T) {
	assertClosedJSONKeys(t, CredentialExport{}, "id", "connection_id", "note", "enabled", "revision", "credential_version", "deleted_at", "created_at", "updated_at")
	assertClosedJSONKeys(t, CredentialVersionExport{}, "credential_id", "credential_version", "display_head", "display_tail", "enabled", "revision", "created_at", "retired_at")
	assertClosedJSONKeys(t, DonationUseExport{}, "id", "donation_id", "donation_key_id", "native_services", "enabled", "discovery_enabled", "revision", "approved_revision", "pending_revision", "created_at", "updated_at", "revisions", "health", "rerank_path_override")
	assertClosedJSONKeys(t, DonationUseHealthExport{}, "credential_id", "credential_version", "failure_streak", "failure_disabled", "retry_after_until", "backoff_retry_at", "backoff_period", "backoff_source", "backoff_stage", "updated_at")
	assertClosedJSONKeys(t, DonationModelCooldownExport{}, "upstream_model_id", "reason", "retry_at")
	assertClosedJSONKeys(t, SourceRevisionExport{}, "discovery_source_id", "discovery_source_revision", "credential_id", "credential_version", "base_url", "list_format", "created_at")
}

func TestRerankPathExportAndUseDeletion(t *testing.T) {
	fixture := newLifecycleTestFixture(t, 100)
	owner := seedLifecycleUser(t, fixture.store.DB(), "rerank-export-owner", false, 1)
	tx, err := fixture.store.DB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	seedExportConnection(t, tx, owner, "/submitted/reranks")
	if _, err = tx.ExecContext(t.Context(), "UPDATE endpoints SET rerank_path='/self/reranks' WHERE user_id=?", owner); err != nil {
		t.Fatal(err)
	}
	out, err := exportConnections(t.Context(), tx, ExportRequest{UserID: owner, Limit: 10000})
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, use := range out.DonationUses {
		if len(use.NativeServices) != 1 || use.NativeServices[0] != "rerank" {
			continue
		}
		found = true
		if use.RerankPathOverride == nil || *use.RerankPathOverride != "/managed/reranks" || len(use.Revisions) != 2 || use.Revisions[1].RerankPath != "/submitted/reranks" {
			t.Fatalf("path export: %+v", use)
		}
	}
	if !found {
		t.Fatal("missing rerank use")
	}
	if _, err = tx.ExecContext(t.Context(), "DELETE FROM donations WHERE user_id=?", owner); err != nil {
		t.Fatal(err)
	}
	out, err = exportConnections(t.Context(), tx, ExportRequest{UserID: owner, Limit: 10000})
	if err != nil || len(out.DonationUses) != 0 {
		t.Fatal("deleted paths retained", err)
	}
}
