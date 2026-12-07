package donation

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/agentplan"
	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/connectionstore"
	"github.com/waiting-here/NonbiriAPI/internal/connectionstore/testseed"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

func seedDonorManualModel(t *testing.T, e *donationTestEnv, endpointKeyID int64, modelID string) {
	t.Helper()
	now := e.clock.Load()
	if _, err := e.store.DB().Exec(`INSERT INTO model_pair_catalog(endpoint_key_id,normalized_model_id,automatic_supports,manual_supports,automatic_revision,pair_revision,updated_at)
 VALUES(?,?,0,1,0,1,?)
 ON CONFLICT(endpoint_key_id,normalized_model_id) DO UPDATE SET manual_supports=1,pair_revision=pair_revision+1`, endpointKeyID, modelID, now); err != nil {
		t.Fatal(err)
	}
	if _, err := e.store.DB().Exec(`INSERT INTO model_catalog_entries(native_service_mask,endpoint_key_id,source_type,source_identity,normalized_model_id,provider,source_revision,created_at,updated_at)
 VALUES(0,?,'manual',?,?,'donor',1,?,?)`, endpointKeyID, modelID, modelID, now, now); err != nil {
		t.Fatal(err)
	}
}

func seedCharityManualModel(t *testing.T, e *donationTestEnv, donationKeyID int64, modelID, displayName string) {
	t.Helper()
	now := e.clock.Load()
	if _, err := e.store.DB().Exec(`INSERT INTO donation_key_manual_models(donation_key_id,normalized_model_id,display_name,revision,created_at,updated_at)
 VALUES(?,?,?,1,?,?)`, donationKeyID, modelID, displayName, now, now); err != nil {
		t.Fatal(err)
	}
}

func TestKeyCatalogMergesDualKeyPendingApprovedFailedAndAlignsAgentReads(t *testing.T) {
	e := newDonationTestEnv(t)
	ctx := context.Background()
	adminID := e.seedUser(t, "", nil, true)
	six := int64(6)
	five := int64(5)
	steward6 := e.seedUser(t, "600000000000000006", &six, false)
	steward5 := e.seedUser(t, "500000000000000005", &five, false)
	donor := e.seedUser(t, "100000000000000001", nil, false)

	_, phys1 := e.seedEndpointKey(t, donor, 'a')
	_, phys2 := e.seedEndpointKey(t, donor, 'b')

	tx, err := e.store.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	src1, err := testseed.SeedDiscoveryCatalogTx(ctx, tx, testseed.DiscoveryCatalogInput{
		EndpointKeyID: phys1,
		ListFormat:    "openai",
		Models: []testseed.DiscoveryModel{
			{ID: "auto-only", Provider: "openai"},
			{ID: "overlap-all", Provider: "openai"},
		},
		At: donationTestNow,
	})
	if err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	auth1, err := connectionstore.LoadDiscoveryAuthorizationTx(ctx, tx, connectionstore.SourceAuthorizationRef{
		OwnerUserID: donor, SourceID: src1.SourceID, Purpose: connectionstore.SourceSelf,
	})
	if err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	src2, err := testseed.SeedDiscoverySourceTx(ctx, tx, testseed.DiscoverySourceInput{
		EndpointKeyID: phys2,
		ListFormat:    "openai",
		At:            donationTestNow,
	})
	if err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	auth2, err := connectionstore.LoadDiscoveryAuthorizationTx(ctx, tx, connectionstore.SourceAuthorizationRef{
		OwnerUserID: donor, SourceID: src2.SourceID, Purpose: connectionstore.SourceSelf,
	})
	if err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	// Seed donor manual models BEFORE creating the never-approved dual-key donation.
	seedDonorManualModel(t, e, phys1, "donor-only")
	seedDonorManualModel(t, e, phys1, "overlap-all")
	seedDonorManualModel(t, e, phys2, "key2-donor-only")

	expires := donationTestNow + 7200
	created, err := e.service.Create(ctx, donor,
		donationMutation(t, 'M', http.MethodPost, routeDonations, nil, map[string]any{"dual": true}),
		CreateInput{
			Description:         "dual-key pending donation",
			OwnershipAuthorized: true,
			Keys: []CreateKeyInput{
				{
					EndpointKeyID:           phys1,
					ExpiresAt:               &expires,
					NativeServices:          []contract.NativeService{contract.NativeServiceChatCompletions},
					DiscoverySourceID:       &src1.SourceID,
					DiscoverySourceRevision: &auth1.SourceRevision,
				},
				{
					EndpointKeyID:           phys2,
					ExpiresAt:               &expires,
					NativeServices:          []contract.NativeService{contract.NativeServiceChatCompletions},
					DiscoverySourceID:       &src2.SourceID,
					DiscoverySourceRevision: &auth2.SourceRevision,
				},
			},
		},
	)
	if err != nil {
		t.Fatal(err)
	}
	donationID := parseTestID(t, created.Value.ID)
	dKey1 := parseTestID(t, created.Value.Keys[0].ID)
	dKey2 := parseTestID(t, created.Value.Keys[1].ID)

	// Add charity-side manual models on Key 1 (including overlap).
	seedCharityManualModel(t, e, dKey1, "charity-only", "Charity Custom Label")
	seedCharityManualModel(t, e, dKey1, "overlap-all", "Overlap Custom Label")

	// Key 1 catalog on never-approved pending donation: 4 distinct models, strictly isolated from Key 2!
	page1, err := e.service.KeyCatalogAdmin(ctx, donationID, dKey1, "", pagination.Default())
	if err != nil {
		t.Fatalf("KeyCatalogAdmin key1 failed: %v", err)
	}
	if len(page1.Sources) != 1 || page1.Sources[0].Scope != "pending" || page1.Sources[0].DiscoveryState != "succeeded" || page1.Sources[0].DiscoveredCount == nil || *page1.Sources[0].DiscoveredCount != 2 {
		t.Fatalf("unexpected key1 sources: %+v", page1.Sources)
	}
	if page1.Pagination.TotalItems != "4" || len(page1.Data) != 4 {
		t.Fatalf("expected 4 merged models on key1, got %+v", page1)
	}
	byID := map[string]KeyCatalogItem{}
	for _, it := range page1.Data {
		byID[it.ModelID] = it
	}
	if it := byID["auto-only"]; !it.InPendingDiscovery || it.InApprovedDiscovery || it.InDonorManual || it.InCharityManual || it.DiscoverySourceID == "" {
		t.Fatalf("auto-only flags wrong: %+v", it)
	}
	if it := byID["donor-only"]; it.InPendingDiscovery || it.InApprovedDiscovery || !it.InDonorManual || it.InCharityManual || it.DiscoverySourceID != "" {
		t.Fatalf("donor-only flags wrong: %+v", it)
	}
	if it := byID["charity-only"]; it.InPendingDiscovery || it.InApprovedDiscovery || it.InDonorManual || !it.InCharityManual || it.DisplayName != "Charity Custom Label" {
		t.Fatalf("charity-only flags wrong: %+v", it)
	}
	if it := byID["overlap-all"]; !it.InPendingDiscovery || it.InApprovedDiscovery || !it.InDonorManual || !it.InCharityManual || it.DisplayName != "Overlap Custom Label" {
		t.Fatalf("overlap-all flags wrong: %+v", it)
	}

	// Keyword filter q (case-insensitive on display_name and model_id) and empty non-null array on miss.
	filtered, err := e.service.KeyCatalogAdmin(ctx, donationID, dKey1, "custom label", pagination.Default())
	if err != nil || filtered.Pagination.TotalItems != "2" || len(filtered.Data) != 2 {
		t.Fatalf("filtered catalog wrong: %+v, %v", filtered, err)
	}
	emptyRes, err := e.service.KeyCatalogAdmin(ctx, donationID, dKey1, "nonexistent-keyword", pagination.Default())
	if err != nil || emptyRes.Data == nil || len(emptyRes.Data) != 0 || emptyRes.Sources == nil {
		t.Fatalf("empty catalog must serialize non-null slices: %+v, %v", emptyRes, err)
	}
	rawJSON, _ := json.Marshal(emptyRes)
	if strings.Contains(string(rawJSON), `"data":null`) || strings.Contains(string(rawJSON), `"sources":null`) {
		t.Fatalf("null slice in JSON: %s", string(rawJSON))
	}

	never, err := e.service.KeyCatalogAdmin(ctx, donationID, dKey2, "", pagination.Default())
	if err != nil || len(never.Sources) != 1 || never.Sources[0].DiscoveryState != "unknown" || never.Sources[0].DiscoveredCount != nil || len(never.Data) != 1 || !never.Data[0].InDonorManual {
		t.Fatal("never fetched", never, err)
	}
	// Simulate a failed discovery refresh on BOTH Key 1 (has prior last_successful_run_id) and Key 2 (no prior success).
	for _, srID := range []int64{src1.SourceRevisionID, src2.SourceRevisionID} {
		res, err := e.store.DB().Exec(`INSERT INTO discovery_runs(source_revision_id,source_revision_snapshot,credential_version_id,result_generation,authorization_kind,state,safe_class,safe_diagnostic,started_at,completed_at,model_count)
 SELECT id,source_revision,credential_version_id,99,'self','failed','unavailable','secret-diag-must-not-leak',?, ?,0 FROM discovery_source_revisions WHERE id=?`,
			donationTestNow+10, donationTestNow+11, srID)
		if err != nil {
			t.Fatal(err)
		}
		failRunID, _ := res.LastInsertId()
		if _, err := e.store.DB().Exec(`UPDATE discovery_source_states SET current_run_id=?,result_generation=99 WHERE source_revision_id=?`, failRunID, srID); err != nil {
			t.Fatal(err)
		}
	}

	// Key 1: state honestly reports "failed", retains cached discovered models from last_successful_run_id + manual models, never leaks safe_diagnostic!
	afterFail1, err := e.service.KeyCatalogAdmin(ctx, donationID, dKey1, "", pagination.Default())
	if err != nil || len(afterFail1.Sources) != 1 || afterFail1.Sources[0].DiscoveryState != "failed" || len(afterFail1.Data) != 4 {
		t.Fatalf("key1 after failed refresh lost cached/manual models: %+v, %v", afterFail1, err)
	}
	// Key 2: never succeeded discovery, now failed -> donor manual model ("key2-donor-only") is STILL visible and isolated from Key 1!
	afterFail2, err := e.service.KeyCatalogAdmin(ctx, donationID, dKey2, "", pagination.Default())
	if err != nil || len(afterFail2.Sources) != 1 || afterFail2.Sources[0].DiscoveryState != "failed" || afterFail2.Sources[0].DiscoveredCount != nil || len(afterFail2.Data) != 1 || afterFail2.Data[0].ModelID != "key2-donor-only" || !afterFail2.Data[0].InDonorManual {
		t.Fatalf("key2 after failed discovery should still list its donor manual model: %+v, %v", afterFail2, err)
	}

	// Verify AgentIntelligence and AgentRead("donation_models") also retain last_successful_run_id automatic models AND include 'donor_manual'!
	readTx, err := e.store.ReadDB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	intelRaw, _, err := e.service.AgentIntelligence(ctx, readTx, donationID)
	if err != nil {
		readTx.Rollback()
		t.Fatalf("AgentIntelligence failed: %v", err)
	}
	if !strings.Contains(string(intelRaw), `"donor-only"`) || !strings.Contains(string(intelRaw), `"donor_manual"`) || !strings.Contains(string(intelRaw), `"auto-only"`) {
		readTx.Rollback()
		t.Fatalf("AgentIntelligence missing donor_manual or cached automatic model: %s", string(intelRaw))
	}
	agentModelsRaw, err := e.service.AgentRead(ctx, readTx, agentplan.Actor{ID: adminID, Role: "admin"}, "donation_models", json.RawMessage(`{"donation_id":"`+created.Value.ID+`","source":"donor_manual"}`), func(context.Context, *sql.Tx, agentplan.Actor, string) error { return nil })
	_ = readTx.Rollback()
	if err != nil || !strings.Contains(string(agentModelsRaw), `"donor-only"`) || !strings.Contains(string(agentModelsRaw), `"key2-donor-only"`) {
		t.Fatalf("AgentRead donor_manual failed: %s, err=%v", string(agentModelsRaw), err)
	}

	// A successful empty refresh is distinct from a failed or absent result.
	tx, err = e.store.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = testseed.SeedDiscoveryCatalogTx(ctx, tx, testseed.DiscoveryCatalogInput{EndpointKeyID: phys2, ListFormat: "openai", At: donationTestNow + 15}); err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	zero, err := e.service.AutomationCatalog(ctx, steward6, donationID, dKey2, "", pagination.Default())
	if err != nil || len(zero.Sources) != 1 || zero.DiscoveryState != "succeeded" || zero.Sources[0].DiscoveredCount == nil || *zero.Sources[0].DiscoveredCount != 0 || len(zero.Data) != 1 || zero.Data[0].Source != "donor_manual" || zero.Data[0].Verified {
		t.Fatal("empty discovery", zero, err)
	}

	// Approve donation, then append a new pending service on Key 1 with a new discovery source revision to verify pending vs approved distinction!
	approveDiscoveryDonation(t, e, created.Value, 'N')
	tx2, err := e.store.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	var credID, credVer, credVerNum, grantRevNum int64
	if err := tx2.QueryRowContext(ctx, `SELECT g.credential_id,g.credential_version_id,v.version,g.grant_revision
 FROM endpoint_keys k
 JOIN endpoint_key_grant_revisions g ON g.id=k.current_grant_revision_id
 JOIN credential_versions v ON v.id=g.credential_version_id
 WHERE k.id=?`, phys1).Scan(&credID, &credVer, &credVerNum, &grantRevNum); err != nil {
		tx2.Rollback()
		t.Fatal(err)
	}
	resRev, err := tx2.ExecContext(ctx, `INSERT INTO discovery_source_revisions(source_id,owner_user_id,source_revision,credential_id,credential_version_id,canonical_base_url,list_format,created_at) VALUES(?,?,2,?,?,'https://a.example.test/v2/models','openai',?)`,
		src1.SourceID, donor, credID, credVer, donationTestNow+20)
	if err != nil {
		tx2.Rollback()
		t.Fatal(err)
	}
	rev2ID, _ := resRev.LastInsertId()
	if _, err := tx2.ExecContext(ctx, `UPDATE discovery_sources SET current_revision_id=?,updated_at=? WHERE id=?`, rev2ID, donationTestNow+20, src1.SourceID); err != nil {
		tx2.Rollback()
		t.Fatal(err)
	}
	resRun2, err := tx2.ExecContext(ctx, `INSERT INTO discovery_runs(source_revision_id,source_revision_snapshot,credential_version_id,result_generation,authorization_kind,state,started_at,completed_at,model_count) VALUES(?,2,?,1,'self','succeeded',?,?,2)`,
		rev2ID, credVer, donationTestNow+20, donationTestNow+20)
	if err != nil {
		tx2.Rollback()
		t.Fatal(err)
	}
	run2ID, _ := resRun2.LastInsertId()
	if _, err := tx2.ExecContext(ctx, `INSERT INTO discovery_source_states(source_revision_id,result_generation,current_run_id,last_successful_run_id,updated_at) VALUES(?,1,?,?,?)`,
		rev2ID, run2ID, run2ID, donationTestNow+20); err != nil {
		tx2.Rollback()
		t.Fatal(err)
	}
	if _, err := tx2.ExecContext(ctx, `INSERT INTO model_catalog_entries(discovery_run_id,native_service_mask,source_type,source_identity,normalized_model_id,provider,source_revision,created_at,updated_at) VALUES(?,1,'automatic','2:0','pending-v2-only','openai',2,?,?)`,
		run2ID, donationTestNow+20, donationTestNow+20); err != nil {
		tx2.Rollback()
		t.Fatal(err)
	}
	if _, err := tx2.ExecContext(ctx, `INSERT INTO model_catalog_entries(discovery_run_id,native_service_mask,source_type,source_identity,normalized_model_id,provider,source_revision,created_at,updated_at) VALUES(?,1,'automatic','2:1','overlap-all','openai',2,?,?)`, run2ID, donationTestNow+20, donationTestNow+20); err != nil {
		tx2.Rollback()
		t.Fatal(err)
	}
	if err := tx2.Commit(); err != nil {
		t.Fatal(err)
	}

	revTwo := int64(2)
	appendInput := AppendUsesInput{
		ExpectedRevision:        2,
		DonationKeyID:           dKey1,
		CredentialID:            credID,
		CredentialVersion:       credVerNum,
		GrantRevision:           grantRevNum,
		Items:                   []AppendUseItem{{NativeService: contract.NativeServiceEmbeddings}},
		DiscoverySourceID:       &src1.SourceID,
		DiscoverySourceRevision: &revTwo,
	}
	_, err = e.service.AppendUses(ctx, donor, donationID, appendInput,
		donationMutation(t, 'P', http.MethodPost, routeOwnerUses, []int64{donationID}, map[string]any{"append": "embeddings"}))
	if err != nil {
		t.Fatalf("AppendUses failed: %v", err)
	}

	splitPage, err := e.service.KeyCatalogAdmin(ctx, donationID, dKey1, "", pagination.Default())
	if err != nil {
		t.Fatal(err)
	}
	if len(splitPage.Sources) != 2 || splitPage.Sources[0].Scope != "pending" || splitPage.Sources[1].Scope != "approved" {
		t.Fatalf("expected [pending, approved] sources, got %+v", splitPage.Sources)
	}
	if len(splitPage.Data) != 6 || splitPage.Pagination.TotalItems != "6" {
		t.Fatalf("same name on two submitted revisions lost its origin: %+v", splitPage)
	}

	overlaps, err := e.service.KeyCatalogAdmin(ctx, donationID, dKey1, "overlap-all", pagination.Default())
	if err != nil || len(overlaps.Data) != 2 {
		t.Fatal(overlaps, err)
	}
	for i, item := range overlaps.Data {
		if item.DiscoverySourceRevision != []string{"1", "2"}[i] || item.InApprovedDiscovery != (i == 0) || item.InPendingDiscovery != (i == 1) ||
			!item.InDonorManual || !item.InCharityManual {
			t.Fatal("wrong origin", item)
		}
	}
	catalog, err := e.service.AutomationCatalog(ctx, steward6, donationID, dKey1, "overlap", pagination.Default())
	if err != nil || len(catalog.Data) != 2 || catalog.DiscoveryState != "succeeded" || catalog.DiscoveryRevision != "1" || catalog.Data[0].Source != "both" || catalog.Data[0].ManualEntryID == nil || catalog.Data[1].DiscoverySourceRevision != "2" {
		t.Fatal("automation origin", catalog, err)
	}
	readTx, err = e.store.ReadDB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	intel, _, err := e.service.AgentIntelligence(ctx, readTx, donationID)
	if err != nil || !strings.Contains(string(intel), `"discovery_source_revision":"2"`) || strings.Contains(string(intel), `"auto-only"`) {
		readTx.Rollback()
		t.Fatal("agent used unrelated approval", string(intel), err)
	}
	raw, err := e.service.AgentRead(ctx, readTx, agentplan.Actor{ID: adminID, Role: "admin"}, "donation_models", json.RawMessage(`{"source":"automatic","query":"overlap-all"}`), allowAgent)
	readTx.Rollback()
	if err != nil {
		t.Fatal(err)
	}
	models := decodeAgentReadResult(t, raw, 2)
	if string(models[0]["scope"]) != `"approved"` || string(models[0]["discovery_state"]) != `"failed"` || string(models[1]["scope"]) != `"pending"` || string(models[1]["discovery_source_revision"]) != `"2"` {
		t.Fatal(string(raw))
	}
	splitByID := map[string]KeyCatalogItem{}
	for _, it := range splitPage.Data {
		splitByID[it.ModelID] = it
	}
	if it := splitByID["pending-v2-only"]; !it.InPendingDiscovery || it.InApprovedDiscovery {
		t.Fatalf("expected pending-v2-only in pending only: %+v", it)
	}
	if it := splitByID["auto-only"]; it.InPendingDiscovery || !it.InApprovedDiscovery {
		t.Fatalf("expected auto-only in approved only: %+v", it)
	}

	// Steward permissions and donation-wide scope checks.
	setReviewOnlyPolicy := func(uid int64, scope string, reviewAllowed bool) {
		t.Helper()
		defaults := authz.DefaultStewardPermissions(5)
		perms := map[string]bool{}
		for k := range defaults.Permissions {
			perms[k] = false
		}
		perms["donations.review"] = reviewAllowed
		rawPerms, _ := json.Marshal(perms)
		rawLimits, _ := json.Marshal(defaults.Limits)
		if _, err := e.store.DB().Exec(`INSERT INTO steward_permissions(user_id,revision,permissions,limits,donation_scope,created_at,updated_at)
 VALUES(?,1,?,?,?,?,?)
 ON CONFLICT(user_id) DO UPDATE SET revision=revision+1,permissions=excluded.permissions,donation_scope=excluded.donation_scope,updated_at=excluded.updated_at`,
			uid, string(rawPerms), string(rawLimits), scope, donationTestNow, donationTestNow); err != nil {
			t.Fatal(err)
		}
	}

	// Level six always has full permissions. Exercise delegated review separately at level five.
	if st6Page, err := e.service.KeyCatalogSteward(ctx, steward6, donationID, dKey1, "", pagination.Default()); err != nil || len(st6Page.Data) != 6 {
		t.Fatalf("L6 steward should read catalog, got %+v, err=%v", st6Page, err)
	}

	// L5 with ONLY donations.review=true and standard (mainstream) scope:
	// First, donation is custom (not mainstream) -> out-of-scope returns ErrNotFound!
	setReviewOnlyPolicy(steward5, string(authz.DonationScopeStandard), true)
	if _, err := e.service.KeyCatalogSteward(ctx, steward5, donationID, dKey1, "", pagination.Default()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound for out-of-scope L5 steward, got %v", err)
	}

	// Qualify ALL keys of the donation as mainstream -> in-scope L5 review-only steward can now read!
	qualifyStandardDonation(t, e, created.Value.ID)
	st5Page, err := e.service.KeyCatalogSteward(ctx, steward5, donationID, dKey1, "", pagination.Default())
	if err != nil || len(st5Page.Data) != 6 {
		t.Fatalf("in-scope L5 review-only steward should read catalog, got %+v, err=%v", st5Page, err)
	}

	mux := http.NewServeMux()
	if err := RegisterStewardRoutes(recurringHTTPRegistrar{mux, steward5}, e.service); err != nil {
		t.Fatal(err)
	}
	getCatalog := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/api/steward/donations/"+created.Value.ID+"/keys/"+created.Value.Keys[0].ID+"/catalog?page_size=10&q=overlap", nil)
		req = req.WithContext(authz.WithStewardPermission(req.Context(), authz.StewardRoutePermission(req.Method, req.URL.Path)))
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}
	if rec := getCatalog(); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"total_items":"2"`) || strings.Contains(rec.Body.String(), "secret-diag") {
		t.Fatalf("steward catalog: %d %s", rec.Code, rec.Body.String())
	}
	// Revoke donations.review on L5 -> rejected with ErrPermissionDenied (403)!
	setReviewOnlyPolicy(steward5, string(authz.DonationScopeStandard), false)
	if _, err := e.service.KeyCatalogSteward(ctx, steward5, donationID, dKey1, "", pagination.Default()); !errors.Is(err, authz.ErrPermissionDenied) {
		t.Fatalf("expected ErrPermissionDenied when donations.review revoked, got %v", err)
	}

	if rec := getCatalog(); rec.Code != http.StatusForbidden {
		t.Fatalf("revoked review %d %s", rec.Code, rec.Body.String())
	}
	// Verify the admin response shape.
	muxAdmin := http.NewServeMux()
	if err := RegisterAdminRoutes(recurringHTTPRegistrar{mux: muxAdmin}, e.service); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/admin/api/donations/"+created.Value.ID+"/keys/"+created.Value.Keys[0].ID+"/catalog?page=1&page_size=20", nil)
	muxAdmin.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("admin HTTP GET catalog status=%d body=%s", rec.Code, rec.Body.String())
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &top); err != nil {
		t.Fatal(err)
	}
	gotKeys := make([]string, 0, len(top))
	for k := range top {
		gotKeys = append(gotKeys, k)
	}
	wantKeys := map[string]bool{"sources": true, "data": true, "pagination": true}
	if len(gotKeys) != 3 || !wantKeys["sources"] || !wantKeys["data"] || !wantKeys["pagination"] {
		t.Fatalf("unexpected top-level JSON keys: %v", reflect.ValueOf(top).MapKeys())
	}
}

func TestKeyCatalogPendingPagesAndExpiredMember(t *testing.T) {
	e := newDonationTestEnv(t)
	ctx := context.Background()
	admin := e.seedUser(t, "", nil, true)
	five := int64(5)
	actor := e.seedUser(t, "pending-reviewer", &five, false)
	p := authz.DefaultStewardPermissions(5)
	for k := range p.Permissions {
		p.Permissions[k] = k == "donations.review"
	}
	p.DonationScope = authz.DonationScopeFull
	writeDonationPolicy(t, e, actor, p)
	owner := e.seedUser(t, "pending-donor", nil, false)
	other := e.seedUser(t, "other-donor", nil, false)
	_, a := e.seedEndpointKey(t, owner, 'a')
	_, b := e.seedEndpointKey(t, owner, 'b')
	_, c := e.seedEndpointKey(t, other, 'c')
	for i := 0; i < 12; i++ {
		seedDonorManualModel(t, e, a, fmt.Sprintf("same-prefix-%02d", i))
	}
	seedDonorManualModel(t, e, b, "second-key")
	d := e.createDonation(t, owner, a, b)
	foreign := e.createDonation(t, other, c)
	id, ka, kb := parseTestID(t, d.ID), parseTestID(t, d.Keys[0].ID), parseTestID(t, d.Keys[1].ID)
	if _, err := e.service.KeyCatalogAdmin(ctx, parseTestID(t, foreign.ID), ka, "", pagination.Default()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign parent: %v", err)
	}
	// First submission, no approved uses, no charity model or binding yet.
	page, err := e.service.KeyCatalogSteward(ctx, actor, id, ka, "PREFIX", pagination.Request{Page: 2, Size: 10})
	if err != nil || page.Pagination.TotalItems != "12" || len(page.Data) != 2 || page.Data[0].ModelID != "same-prefix-10" || page.Data[1].ModelID != "same-prefix-11" {
		t.Fatalf("pending page: %+v, %v", page, err)
	}
	entries, err := e.service.AutomationCatalog(ctx, actor, id, kb, "", pagination.Default())
	if err != nil || len(entries.Data) != 1 || entries.Data[0].UpstreamModelID != "second-key" || entries.Data[0].Verified || entries.Data[0].Source != "donor_manual" {
		t.Fatalf("second key: %+v, %v", entries, err)
	}
	// The remaining live key qualifies, but an expired custom key must not
	// expose the owner's personal catalog while cleanup is pending.
	main := controlModel(t, e, "pending-main", true)
	e.seedBinding(t, main, ka, "model-a", 0)
	p.DonationScope = authz.DonationScopeStandard
	writeDonationPolicy(t, e, actor, p)
	if _, err := e.service.AutomationCatalog(ctx, actor, id, ka, "", pagination.Default()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("partial qualification: %v", err)
	}
	if _, err := e.store.DB().Exec("UPDATE donation_keys SET expires_at=? WHERE id=?", donationTestNow, kb); err != nil {
		t.Fatal(err)
	}
	seedDonorManualModel(t, e, b, "private-after-expiry")
	entries, err = e.service.AutomationCatalog(ctx, actor, id, kb, "", pagination.Default())
	if err != nil || len(entries.Data) != 0 || len(entries.Sources) != 0 {
		t.Fatalf("expired member: %+v, %v", entries, err)
	}
	if live, err := e.service.KeyCatalogSteward(ctx, actor, id, ka, "", pagination.Default()); err != nil || len(live.Data) != 12 {
		t.Fatalf("live member: %+v, %v", live, err)
	}
	tx, err := e.store.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	got, err := e.service.AgentRead(ctx, tx, agentplan.Actor{ID: admin, Role: "admin"}, "donation_models", json.RawMessage(`{}`), allowAgent)
	if err != nil || strings.Contains(string(got), "private-after-expiry") || !strings.Contains(string(got), "same-prefix-11") {
		t.Fatalf("agent mixed key: %s %v", got, err)
	}
}
