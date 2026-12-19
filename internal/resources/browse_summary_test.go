package resources

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/connectionstore/testseed"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

// Catalog freshness affects new selections; explicit saved targets retain their
// authority. Models belonging to another owner must not affect browse counts.
func seedBrowseModels(t *testing.T, env *resourceTestEnvironment, owner, other, keyID int64, count int) {
	t.Helper()
	tx, err := env.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for _, name := range []string{"stale", "automatic"} {
		if _, err := testseed.SeedDiscoveryCatalogTx(context.Background(), tx, testseed.DiscoveryCatalogInput{EndpointKeyID: keyID, ListFormat: "openai", Models: []testseed.DiscoveryModel{{ID: name}}, At: resourceTestNow}); err != nil {
			t.Fatal(err)
		}
	}
	for i, name := range []string{"manual", "automatic", "stale", "unsupported"} {
		manual, automatic, revision := 0, 0, 0
		if i == 0 {
			manual = 1
		}
		if i == 1 {
			automatic, revision = 1, 3
		}
		if i == 2 {
			automatic, revision = 1, 2
		}
		if _, err := tx.Exec(`INSERT INTO model_pair_catalog(endpoint_key_id,normalized_model_id,manual_supports,automatic_supports,automatic_revision,updated_at) VALUES(?,?,?,?,?,?)`, keyID, name, manual, automatic, revision, resourceTestNow); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := tx.Exec(`INSERT INTO model_catalog_entries(endpoint_key_id,source_type,source_identity,normalized_model_id,source_revision,native_service_mask,created_at,updated_at) VALUES(?,'manual','manual','manual',1,0,?,?)`, keyID, resourceTestNow, resourceTestNow); err != nil {
		t.Fatal(err)
	}
	models, err := tx.Prepare(`INSERT INTO models(user_id,provider,model,full_name,binding_revision,created_at,updated_at) VALUES(?,'logical',?,?,1,?,?)`)
	if err != nil {
		t.Fatal(err)
	}
	defer models.Close()
	for i := 0; i <= count; i++ {
		user := owner
		if i == count {
			user = other
		}
		name := fmt.Sprintf("model-%05d", i)
		result, err := models.Exec(user, name, "logical/"+name, resourceTestNow, resourceTestNow)
		if err != nil {
			t.Fatal(err)
		}
		id, err := result.LastInsertId()
		if err != nil {
			t.Fatal(err)
		}
		if user == owner {
			seedResourceBindingTx(t, tx, id, keyID, []string{"manual", "automatic", "stale", "unsupported"}[i%4], 0)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func TestResourceBrowseCountsCompleteOwnerSetWithBoundedPreviewsAndIndexedPages(t *testing.T) {
	env := newResourceTestEnvironment(t)
	owner, other := env.seedUser(t, "browse-owner"), env.seedUser(t, "browse-other")
	ep := env.createEndpoint(t, owner, resourceTestKey('a'))
	eid := resourceTestID(t, ep.ID)
	key := env.createEndpointKey(t, owner, eid, resourceTestKey('b'))
	kid := resourceTestID(t, key.ID)
	seedBrowseModels(t, env, owner, other, kid, 10_017)
	if _, err := env.store.DB().Exec(`UPDATE endpoint_key_limits SET max_concurrency=17,max_rpm=123 WHERE endpoint_key_id=?`, kid); err != nil {
		t.Fatal(err)
	}
	before := env.rowCount(t, `SELECT total_changes()`)
	started := time.Now()
	endpoints, err := env.repository.ListEndpointsPage(context.Background(), owner, pagination.Default())
	if err != nil {
		t.Fatal(err)
	}
	if got := endpoints.Data[0].Browse; got == nil || got.ModelCount != "10017" || got.AvailableKeyCount != "1" || got.State != "available" {
		t.Fatalf("endpoint browse=%+v", got)
	}
	keys, err := env.repository.ListEndpointKeysPage(context.Background(), owner, eid, pagination.Default())
	if err != nil {
		t.Fatal(err)
	}
	if got := keys.Data[0].Browse; got == nil || got.ModelCount != "10017" || got.BindingCount != "10017" || got.AvailableBindingCount != "10017" || len(got.Preview) != 3 || got.Discovery.State != "succeeded" {
		t.Fatalf("key browse=%+v", got)
	}
	for _, size := range []int{10, 20, 50, 100} {
		window := pagination.Request{Page: pagination.MaxPage, Size: size}
		page, err := env.repository.ListKeyBindingsPage(context.Background(), owner, eid, kid, "", window)
		last := (10_017 + size - 1) / size
		if err != nil || page.Pagination == nil || page.Pagination.TotalItems != "10017" || page.Pagination.Page != strconv.Itoa(last) || len(page.Data) != 10_017-(last-1)*size {
			t.Fatalf("size %d: %+v err=%v", size, page, err)
		}
		for _, binding := range page.Data {
			if binding.EndpointID != ep.ID || binding.EndpointKeyID != key.ID || binding.ModelFullName == "logical/model-10017" || binding.MaxConcurrency != 17 || binding.MaxRPM != 123 {
				t.Fatalf("binding projection=%+v", binding)
			}
		}
		all, err := env.repository.ListEndpointBindingsPage(t.Context(), owner, eid, window)
		if err != nil || all.Pagination == nil || all.Pagination.TotalItems != "10017" || len(all.Data) != 10_017-(last-1)*size || all.Data[len(all.Data)-1].ModelFullName != "logical/model-10016" {
			t.Fatalf("endpoint last page: size %d, %v", size, err)
		}
		models, err := env.repository.ListModelsPage(context.Background(), owner, window)
		if err != nil || models.Pagination.TotalItems != "10017" {
			t.Fatalf("models=%+v err=%v", models.Pagination, err)
		}
		for _, model := range models.Data {
			if model.Browse == nil || len(model.Browse.Preview) != 1 || model.Browse.Preview[0].ModelID != model.ID {
				t.Fatalf("model=%+v", model)
			}
		}
	}
	page, err := env.repository.ListKeyBindingsPage(context.Background(), owner, eid, kid, "manual", pagination.Default())
	if err != nil || page.Pagination.TotalItems != "2505" {
		t.Fatalf("filtered=%+v err=%v", page.Pagination, err)
	}
	for _, item := range page.Data {
		if item.UpstreamModelID != "manual" || item.State != "available" {
			t.Fatalf("filtered row=%+v", item)
		}
	}
	if env.rowCount(t, `SELECT total_changes()`) != before {
		t.Fatal("browse mutated storage")
	}
	t.Logf("complete 10017-model summaries and four page sizes in %s", time.Since(started))
	checkPlan := func(scope, order string, args ...any) {
		t.Helper()
		rows, err := env.store.DB().Query(`EXPLAIN QUERY PLAN `+ownedBindingIDSelect+ownedBindingScope+scope+" ORDER BY "+order+" LIMIT 20 OFFSET 9980", args...)
		if err != nil {
			t.Fatal(err)
		}
		var plans []string
		for rows.Next() {
			var id, parent, unused int
			var detail string
			if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
				t.Fatal(err)
			}
			plans = append(plans, detail)
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		rows.Close()
		plan := strings.Join(plans, "\n")
		t.Log(plan)
		if !strings.Contains(plan, "idx_model_binding_targets_key") || strings.Contains(plan, "CORRELATED") {
			t.Fatalf("inverse page must use the target index without per-row eligibility: %s", plan)
		}
	}
	checkPlan(" AND e.id=? AND k.id=?", "t.upstream_model_id,b.id,t.id", owner, owner, eid, kid)
	checkPlan(" AND e.id=?", endpointBindingOrder, owner, owner, eid)
	for _, legacy := range []any{ep, key} {
		body, err := json.Marshal(legacy)
		if err != nil || strings.Contains(string(body), `"browse"`) {
			t.Fatalf("legacy shape changed: %s %v", body, err)
		}
	}
	if _, err := env.repository.ListKeyBindingsPage(context.Background(), other, eid, kid, "", pagination.Default()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign page=%v", err)
	}
	if _, err := env.repository.ListKeyBindingsPage(context.Background(), owner, eid+1, kid, "", pagination.Default()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("wrong parent=%v", err)
	}
	env.authorizer.deny.Store(true)
	if _, err := env.repository.ListKeyBindingsPage(context.Background(), owner, eid, kid, "", pagination.Default()); !errors.Is(err, ErrForbidden) {
		t.Fatalf("revoked page=%v", err)
	}
	env.authorizer.deny.Store(false)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := env.repository.ListKeyBindingsPage(ctx, owner, eid, kid, "", pagination.Default()); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled page=%v", err)
	}
}

func TestResourceBrowseRetainsExplicitSelectionsAndReportsPhysicalReasons(t *testing.T) {
	env := newResourceTestEnvironment(t)
	owner, other := env.seedUser(t, "browse-states-owner"), env.seedUser(t, "browse-states-other")
	ep := env.createEndpoint(t, owner, resourceTestKey('a'))
	eid := resourceTestID(t, ep.ID)
	empty, err := env.repository.ListEndpointsPage(context.Background(), owner, pagination.Default())
	if err != nil || empty.Data[0].Browse.State != "no_keys" {
		t.Fatalf("empty=%+v err=%v", empty, err)
	}
	key := env.createEndpointKey(t, owner, eid, resourceTestKey('b'))
	kid := resourceTestID(t, key.ID)
	seedBrowseModels(t, env, owner, other, kid, 4)
	for _, test := range []struct {
		name, sql, physical string
		available           int
	}{
		{"current", `SELECT 1`, "available", 4},
		{"failed discovery", `SELECT 1`, "available", 4},
		{"key disabled", `UPDATE endpoint_keys SET enabled=0`, "key_disabled", 0},
		{"endpoint disabled", `UPDATE endpoints SET enabled=0`, "endpoint_disabled", 0},
	} {
		t.Run(test.name, func(t *testing.T) {
			if test.name == "failed discovery" {
				tx, err := env.store.DB().Begin()
				if err != nil {
					t.Fatal(err)
				}
				defer tx.Rollback()
				source := seedResourceCheckingDiscoveryTx(t, tx, kid, nil, nil, resourceTestNow, "")
				if _, err := tx.Exec(`UPDATE discovery_runs SET state='failed',safe_class='auth',completed_at=? WHERE id=?`, resourceTestNow, source.RunID); err != nil {
					t.Fatal(err)
				}
				if _, err := tx.Exec(`UPDATE accepted_operations SET state='completed',terminal_at=? WHERE id=(SELECT operation_id FROM discovery_runs WHERE id=?)`, resourceTestNow, source.RunID); err != nil {
					t.Fatal(err)
				}
				if err := tx.Commit(); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := env.store.DB().Exec(test.sql); err != nil {
				t.Fatal(err)
			}
			page, err := env.repository.ListKeyBindingsPage(context.Background(), owner, eid, kid, "", pagination.Default())
			if err != nil {
				t.Fatal(err)
			}
			available := 0
			for _, item := range page.Data {
				if item.State == "available" {
					available++
				}
				if test.physical != "available" && item.State != test.physical {
					t.Fatalf("physical state=%+v", item)
				}
			}
			if available != test.available {
				t.Fatalf("available=%d", available)
			}
			keys, err := env.repository.ListEndpointKeysPage(context.Background(), owner, eid, pagination.Default())
			if err != nil || keys.Data[0].Browse.AvailableBindingCount != strconv.Itoa(available) {
				t.Fatalf("summary=%+v err=%v", keys, err)
			}
		})
	}
	caseID := "rpc_" + strings.Repeat("A", 22)
	if _, err := env.store.DB().Exec(`UPDATE endpoints SET enabled=1; UPDATE endpoint_keys SET enabled=1;`); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.DB().Exec(`INSERT INTO report_cases(id,fingerprint,connector_type,canonical_base_url,status,progress_state,material_version,target_version,deadline,material_count,target_count,distinct_owner_count,created_at)
VALUES(?,zeroblob(32),'openai-compatible','https://example.com/v1','pending_review','complete',1,1,?,0,0,0,?)`, caseID, resourceTestNow+3600, resourceTestNow); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.DB().Exec(`INSERT INTO endpoint_key_suspensions(endpoint_key_id,reason_type,report_case_id,created_at) VALUES(?,'report_case',?,?)`, kid, caseID, resourceTestNow); err != nil {
		t.Fatal(err)
	}
	page, err := env.repository.ListKeyBindingsPage(context.Background(), owner, eid, kid, "", pagination.Default())
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range page.Data {
		if item.State != "key_suspended" {
			t.Fatalf("suspension=%+v", item)
		}
	}
	endpoints, err := env.repository.ListEndpointsPage(context.Background(), owner, pagination.Default())
	if err != nil || endpoints.Data[0].Browse.State != "no_usable_key" || endpoints.Data[0].Browse.AvailableKeyCount != "0" {
		t.Fatalf("endpoint=%+v err=%v", endpoints, err)
	}
	seedDeletionTestMembership(t, env, owner, kid, "openai-compatible")
	keys, err := env.repository.ListEndpointKeysPage(context.Background(), owner, eid, pagination.Default())
	if err != nil || keys.Data[0].Browse.DonationEligibility != "security_processing" {
		t.Fatalf("suspension takes precedence over membership: %+v %v", keys, err)
	}
	for _, tc := range []struct {
		donated, suspended, want string
	}{
		{"true", "security_processing", "1"},
		{"false", "security_processing", "0"},
		{"true", "none", "0"},
	} {
		filtered, err := env.repository.FilterEndpointKeysPage(context.Background(), owner, eid,
			EndpointKeyPageFilters{Donated: tc.donated, SuspensionState: tc.suspended}, pagination.Default())
		if err != nil || filtered.Pagination.TotalItems != tc.want {
			t.Fatalf("independent membership/security filters %+v: %+v %v", tc, filtered, err)
		}
	}
}

func TestDonationSelectionBrowseUsesSubmissionOccupancyAndLiteralSearch(t *testing.T) {
	env := newResourceTestEnvironment(t)
	owner, other := env.seedUser(t, "donation-browse-owner"), env.seedUser(t, "donation-browse-other")
	ep := env.createEndpoint(t, owner, resourceTestKey('a'))
	eid := resourceTestID(t, ep.ID)
	key := env.createEndpointKey(t, owner, eid, resourceTestKey('b'))
	kid := resourceTestID(t, key.ID)
	if _, err := env.store.DB().Exec(`UPDATE endpoint_keys SET enabled=0,note='Alpha%_资源' WHERE id=?`, kid); err != nil {
		t.Fatal(err)
	}
	assertEligibility := func(want string) {
		t.Helper()
		page, err := env.repository.SearchEndpointKeysPage(context.Background(), owner, eid, "ALPHA%_", pagination.Default())
		if err != nil || len(page.Data) != 1 || page.Pagination.TotalItems != "1" || page.Data[0].Browse.DonationEligibility != want {
			t.Fatalf("donation eligibility want %s: %+v %v", want, page, err)
		}
	}
	assertEligibility("eligible")
	_, donationKeyID := seedDeletionTestMembership(t, env, owner, kid, "openai-compatible")
	assertEligibility("already_donated")
	if _, err := env.store.DB().Exec(`UPDATE donation_keys SET expires_at=? WHERE id=?`, resourceTestNow, donationKeyID); err != nil {
		t.Fatal(err)
	}
	assertEligibility("already_donated")
	if env.rowCount(t, `SELECT COUNT(*) FROM donation_key_memberships WHERE endpoint_key_id=?`, kid) != 1 {
		t.Fatal("browse detached an expired membership")
	}
	tx, err := env.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err := terminateDeletionTestMemberships(context.Background(), tx, []int64{kid}, resourceTestNow); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	assertEligibility("eligible")
	page, err := env.repository.SearchEndpointKeysPage(context.Background(), owner, eid, "Alpha__", pagination.Default())
	if err != nil || page.Pagination.TotalItems != "0" {
		t.Fatalf("wildcard interpreted: %+v %v", page, err)
	}
	if _, err := env.repository.SearchEndpointKeysPage(context.Background(), other, eid, "Alpha", pagination.Default()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign searched keys: %v", err)
	}
	api := &httpAPI{repository: env.repository}
	for _, query := range []string{"page=1&q=a&q=b", "page=1&q=%C2%85", "page=1&q=%ED%A0%80", "page=1&q=" + strings.Repeat("a", 129)} {
		w := resourceHTTPCall(t, api.listEndpointKeys, UserPrincipal{UserID: owner}, "GET", "/api/endpoints/"+ep.ID+"/keys?"+query, "", "", map[string]string{"id": ep.ID})
		if w.Code != 400 {
			t.Fatalf("malformed key search: %s %d", query, w.Code)
		}
	}
}

func TestEndpointBindingPagesCoverAllKeysAndOnlyThisEndpoint(t *testing.T) {
	env := newResourceTestEnvironment(t)
	owner, other := env.seedUser(t, "by-endpoint"), env.seedUser(t, "second-owner")
	ep := env.createEndpoint(t, owner, resourceTestKey('a'))
	eid := resourceTestID(t, ep.ID)
	registrar := &resourceTestRegistrar{}
	if err := RegisterRoutes(registrar, env.repository); err != nil {
		t.Fatal(err)
	}
	handler := registrar.handlers["GET /api/endpoints/{id}/bindings"]
	if handler == nil {
		t.Fatal("missing endpoint binding list")
	}
	read := func(user int64, query, body string, status int) Page[KeyBindingView] {
		t.Helper()
		w := resourceHTTPCall(t, handler, UserPrincipal{UserID: user}, "GET", "/api/endpoints/"+ep.ID+"/bindings"+query, body, "", map[string]string{"id": ep.ID})
		if w.Code != status {
			t.Fatalf("read %q: status %d, want %d", query, w.Code, status)
		}
		var page Page[KeyBindingView]
		if status == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || page.Pagination == nil || page.Data == nil || page.NextCursor != nil {
				t.Fatalf("expected a numbered page, err=%v", err)
			}
		}
		return page
	}
	if empty := read(owner, "", "", 200); empty.Pagination.TotalItems != "0" || len(empty.Data) != 0 {
		t.Fatal("new endpoint is not empty")
	}
	key := env.createEndpointKey(t, owner, eid, resourceTestKey('b'))
	kid := resourceTestID(t, key.ID)
	seedBrowseModels(t, env, owner, other, kid, 11)
	key2 := env.createEndpointKey(t, owner, eid, resourceTestKey('c'))
	kid2 := resourceTestID(t, key2.ID)
	otherEndpoint := env.createEndpointWithConnector(t, owner, resourceTestKey('d'), "anthropic-compatible", true)
	extraKey := env.createEndpointKey(t, owner, resourceTestID(t, otherEndpoint.ID), resourceTestKey('e'))
	// Give one model a second source on this endpoint and one on another endpoint.
	tx, err := env.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	var modelID int64
	if err := tx.QueryRow("SELECT id FROM models WHERE user_id=? ORDER BY id LIMIT 1", owner).Scan(&modelID); err != nil {
		t.Fatal(err)
	}
	seedResourceBindingTx(t, tx, modelID, kid2, "target-b", 1)
	seedResourceBindingTx(t, tx, modelID, resourceTestID(t, extraKey.ID), "outside", 2)
	if _, err := tx.Exec("UPDATE endpoint_keys SET enabled=0 WHERE id=?", kid2); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	before := env.rowCount(t, "SELECT total_changes()")
	first := read(owner, "?page=1&page_size=10", "", 200)
	last := read(owner, "?page=999&page_size=10", "", 200)
	if first.Pagination.TotalItems != "12" || len(first.Data) != 10 || last.Pagination.Page != "2" || len(last.Data) != 2 {
		t.Fatalf("first and last: %+v %+v", first.Pagination, last.Pagination)
	}
	seen := map[string]bool{}
	models := map[string]bool{}
	for i, item := range append(first.Data, last.Data...) {
		if item.EndpointID != ep.ID || seen[item.TargetID] || item.UpstreamModelID == "outside" {
			t.Fatalf("unexpected endpoint target on row %d", i)
		}
		seen[item.TargetID] = true
		models[item.ModelID] = true
		if i == 1 {
			if item.ModelID != first.Data[0].ModelID || item.EndpointKeyID != key2.ID || item.State != "key_disabled" || item.UpstreamModelID != "target-b" {
				t.Fatalf("lost the second source: %+v", item)
			}
		} else if item.EndpointKeyID != key.ID {
			t.Fatalf("unexpected key on row %d", i)
		}
	}
	if len(models) != 11 || env.rowCount(t, "SELECT total_changes()") != before {
		t.Fatal("changed storage or lost a model")
	}
	read(other, "?page=1", "", 404)
	for _, query := range []string{"?cursor=x", "?page=1&page=2", "?page_size=8", "?upstream_model_id=ignored", "?key_id=" + key.ID} {
		read(owner, query, "", 400)
	}
	read(owner, "", "{}", 400)
}

func TestKeyBindingPageHTTPStrictScopeAndWindow(t *testing.T) {
	env := newResourceTestEnvironment(t)
	owner := env.seedUser(t, "binding-page-http-owner")
	ep := env.createEndpoint(t, owner, resourceTestKey('a'))
	eid := resourceTestID(t, ep.ID)
	key := env.createEndpointKey(t, owner, eid, resourceTestKey('b'))
	api := &httpAPI{repository: env.repository}
	pathValues := map[string]string{"id": ep.ID, "keyId": key.ID}
	for _, query := range []string{"cursor=", "limit=20", "page=0", "page=1&page=2", "page_size=30", "upstream_model_id=", "upstream_model_id=a&upstream_model_id=b", "upstream_model_id=" + url.QueryEscape(strings.Repeat("界", 513)), "upstream_model_id=a%00b", "extra=1"} {
		w := resourceHTTPCall(t, api.listKeyBindings, UserPrincipal{UserID: owner}, "GET", "/api/endpoints/"+ep.ID+"/keys/"+key.ID+"/bindings?"+query, "", "", pathValues)
		if w.Code != 400 {
			t.Fatalf("%s: %d %s", query, w.Code, w.Body.String())
		}
	}
	for _, query := range []string{"", "?page=999&page_size=10", "?upstream_model_id=" + url.QueryEscape("完整/model ID")} {
		w := resourceHTTPCall(t, api.listKeyBindings, UserPrincipal{UserID: owner}, "GET", "/api/endpoints/"+ep.ID+"/keys/"+key.ID+"/bindings"+query, "", "", pathValues)
		var page Page[KeyBindingView]
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil || page.Pagination == nil || page.Pagination.TotalItems != "0" || page.Pagination.Page != "1" || page.Data == nil || len(page.Data) != 0 {
			t.Fatalf("%s: %d %s", query, w.Code, w.Body.String())
		}
	}
	w := resourceHTTPCall(t, api.listKeyBindings, UserPrincipal{UserID: owner}, "GET", "/api/endpoints/"+ep.ID+"/keys/"+key.ID+"/bindings", "{}", "", pathValues)
	if w.Code != 400 {
		t.Fatalf("GET body=%d", w.Code)
	}
}

func TestEndpointKeyBrowseCountsDistinctBindingsWithLiveServiceMasks(t *testing.T) {
	env := newResourceTestEnvironment(t)
	owner, other := env.seedUser(t, "mask-owner"), env.seedUser(t, "mask-other")
	ep := env.createEndpoint(t, owner, resourceTestKey('a'))
	eid := resourceTestID(t, ep.ID)
	key := env.createEndpointKey(t, owner, eid, resourceTestKey('b'))
	kid := resourceTestID(t, key.ID)
	seedBrowseModels(t, env, owner, other, kid, 3)
	// The three roots select chat, embeddings and images. The chat root also
	// has an image target, which must not inflate either distinct count.
	if _, err := env.store.DB().Exec(`UPDATE model_binding_targets SET native_service_mask=CASE upstream_model_id WHEN 'manual' THEN 1 WHEN 'automatic' THEN 16 ELSE 32 END;
INSERT INTO model_binding_targets(binding_id,endpoint_key_id,upstream_model_id,native_service_mask,selection_origin,ord,created_at,updated_at)
SELECT binding_id,endpoint_key_id,'alternate-image',32,'default',1,created_at,updated_at FROM model_binding_targets WHERE upstream_model_id='manual'`); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, change, available string
	}{
		{"all services", `SELECT 1`, "3"},
		{"chat only", `UPDATE endpoints SET native_service_mask=1`, "1"},
		{"chat and embeddings", `UPDATE endpoints SET native_service_mask=17`, "2"},
		{"credential disabled", `UPDATE credential_versions SET enabled=0`, "0"},
		{"credential restored", `UPDATE credential_versions SET enabled=1`, "2"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := env.store.DB().Exec(tc.change); err != nil {
				t.Fatal(err)
			}
			page, err := env.repository.ListEndpointKeysPage(context.Background(), owner, eid, pagination.Default())
			if err != nil || len(page.Data) != 1 {
				t.Fatalf("key page: %+v %v", page, err)
			}
			got := page.Data[0].Browse
			if got == nil || got.ModelCount != "3" || got.BindingCount != "3" || got.AvailableBindingCount != tc.available {
				t.Fatalf("binding counts: %+v want available=%s", got, tc.available)
			}
		})
	}
}

func TestKeyBindingPagesPreserveTargetOrderAndPreview(t *testing.T) {
	env := newResourceTestEnvironment(t)
	owner, other := env.seedUser(t, "target-order-owner"), env.seedUser(t, "target-order-other")
	ep := env.createEndpoint(t, owner, resourceTestKey('a'))
	eid := resourceTestID(t, ep.ID)
	key := env.createEndpointKey(t, owner, eid, resourceTestKey('b'))
	kid := resourceTestID(t, key.ID)
	seedBrowseModels(t, env, owner, other, kid, 11)
	// A later target belongs to an earlier binding. Sorting by target ID alone
	// or collapsing multiple targets into one binding would change these pages.
	if _, err := env.store.DB().Exec(`INSERT INTO model_binding_targets(binding_id,endpoint_key_id,upstream_model_id,native_service_mask,selection_origin,ord,created_at,updated_at)
SELECT binding_id,endpoint_key_id,'automatic',32,'default',1,created_at,updated_at FROM model_binding_targets WHERE upstream_model_id='manual' ORDER BY binding_id LIMIT 1`); err != nil {
		t.Fatal(err)
	}
	rows, err := env.store.DB().Query(ownedBindingSelect+ownedBindingScope+` AND e.id=? AND k.id=? ORDER BY t.upstream_model_id,b.id,t.id`, owner, owner, eid, kid)
	if err != nil {
		t.Fatal(err)
	}
	var want []KeyBindingView
	for rows.Next() {
		item, err := scanKeyBinding(rows)
		if err != nil {
			t.Fatal(err)
		}
		want = append(want, item)
	}
	err = rows.Err()
	rows.Close()
	if err != nil || len(want) != 12 {
		t.Fatalf("expected targets: %d %v", len(want), err)
	}
	var got []KeyBindingView
	for number := 1; number <= 2; number++ {
		page, err := env.repository.ListKeyBindingsPage(context.Background(), owner, eid, kid, "", pagination.Request{Page: int64(number), Size: 10})
		if err != nil || page.Pagination.TotalItems != "12" || page.Pagination.Page != strconv.Itoa(number) {
			t.Fatalf("page %d: %+v %v", number, page, err)
		}
		got = append(got, page.Data...)
	}
	if !slices.Equal(got, want) {
		t.Fatalf("paged targets: %+v want %+v", got, want)
	}
	keys, err := env.repository.ListEndpointKeysPage(context.Background(), owner, eid, pagination.Default())
	if err != nil || len(keys.Data) != 1 || !slices.Equal(keys.Data[0].Browse.Preview, want[:3]) {
		t.Fatalf("preview: %+v %v", keys, err)
	}
}
