package resources

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestEndpointDeletionReviewPinsAffectedRecords(t *testing.T) {
	env := newResourceTestEnvironment(t)
	user := env.seedUser(t, "review-endpoint-removal")
	endpoint := env.createEndpoint(t, user, resourceTestKey('A'))
	id := resourceTestID(t, endpoint.ID)
	registrar := &resourceTestRegistrar{}
	if err := RegisterRoutes(registrar, env.repository); err != nil {
		t.Fatal(err)
	}
	path := "/api/endpoints/" + endpoint.ID
	params := map[string]string{"id": endpoint.ID}
	principal := UserPrincipal{UserID: user}
	read := func() endpointDeletionReview {
		t.Helper()
		result := resourceHTTPCall(t, registrar.handlers["GET "+routeEndpoint], principal, http.MethodGet, path+"?view=deletion", "", "", params)
		var review endpointDeletionReview
		if result.Code != http.StatusOK || json.Unmarshal(result.Body.Bytes(), &review) != nil || !validEndpointDeletionScope(review.Scope) || review.EndpointID != endpoint.ID || review.Revision != "1" {
			t.Fatalf("review %d: %s", result.Code, result.Body)
		}
		return review
	}
	remove := func(body string, key byte, want int) {
		t.Helper()
		response := resourceHTTPCall(t, registrar.handlers["DELETE "+routeEndpoint], principal, http.MethodDelete, path, body, resourceTestKey(key), params)
		if response.Code != want {
			t.Fatalf("delete got %d, want %d: %s", response.Code, want, response.Body)
		}
	}
	reviewed := func(review endpointDeletionReview) string {
		return `{"expected_revision":"1","expected_scope":"` + review.Scope + `"}`
	}
	empty := read()
	if empty.KeyCount != "0" || empty.ManualCount != "0" || empty.ModelCount != "0" || empty.DonationCount != "0" {
		t.Fatalf("empty review: %+v", empty)
	}
	key := env.createEndpointKey(t, user, id, resourceTestKey('B'))
	keyID := resourceTestID(t, key.ID)
	initial := read()
	if initial.KeyCount != "1" || initial.Scope == empty.Scope {
		t.Fatal("new grant not reflected")
	}
	remove(reviewed(empty), 'C', http.StatusConflict)
	createDeletionTestCandidate(t, env, user, id, keyID, resourceTestKey('D'), "entry-a")
	createDeletionTestCandidate(t, env, user, id, keyID, resourceTestKey('E'), "entry-b")
	manual := read()
	if manual.ManualCount != "2" || manual.Scope == initial.Scope {
		t.Fatal("manual models missing")
	}
	remove(reviewed(initial), 'F', http.StatusConflict)
	model := env.createModel(t, user, resourceTestKey('G'), "test", "two-sources")
	addDeletionTestBindings(t, env, user, resourceTestID(t, model.ID), 0, resourceTestKey('H'), []BindingSelection{
		{EndpointKeyID: keyID, UpstreamModelID: "entry-a"}, {EndpointKeyID: keyID, UpstreamModelID: "entry-b"},
	})
	bound := read()
	if bound.ModelCount != "1" || bound.Scope == manual.Scope {
		t.Fatal("expected one model despite its two sources")
	}
	remove(reviewed(manual), 'I', http.StatusConflict)
	seedDeletionTestMembership(t, env, user, keyID, "openai-compatible")
	env.deletions.run = func(ctx context.Context, tx *sql.Tx, _ int64, keys []int64, now int64) error {
		return terminateDeletionTestMemberships(ctx, tx, keys, now)
	}
	env.clock.Store(resourceTestNow + 20)
	final := read()
	if final.DonationCount != "1" || final.Scope == bound.Scope {
		t.Fatal("donation missing")
	}
	remove(reviewed(bound), 'J', http.StatusConflict)
	for _, value := range []string{`null`, `""`, `123`, `"abc"`, `"` + strings.Repeat("A", 64) + `"`} {
		remove(`{"expected_revision":"1","expected_scope":`+value+`}`, 'K', http.StatusBadRequest)
	}
	other := env.createEndpoint(t, user, resourceTestKey('L'))
	env.createEndpointKey(t, user, resourceTestID(t, other.ID), resourceTestKey('M'))
	if read() != final {
		t.Fatal("changes elsewhere should not alter this endpoint review")
	}
	remove(reviewed(final), 'N', http.StatusNoContent)
	remove(reviewed(final), 'N', http.StatusNoContent)
	remove(reviewed(empty), 'N', http.StatusConflict)
	if env.rowCount(t, "SELECT COUNT(*) FROM endpoint_keys WHERE endpoint_id=?", resourceTestID(t, other.ID)) != 1 {
		t.Fatal("unrelated endpoint changed")
	}
}

func TestEndpointDeletionReviewDetectsEqualCountReplacement(t *testing.T) {
	env := newResourceTestEnvironment(t)
	user := env.seedUser(t, "replace-endpoint-grant")
	endpoint := env.createEndpoint(t, user, resourceTestKey('A'))
	id := resourceTestID(t, endpoint.ID)
	before := env.createEndpointKey(t, user, id, resourceTestKey('B'))
	keyID := resourceTestID(t, before.ID)
	ctx := context.Background()
	old, err := env.repository.reviewEndpointDeletion(ctx, user, id)
	if err != nil {
		t.Fatal(err)
	}
	env.createEndpointKey(t, user, id, resourceTestKey('C'))
	mutation := resourceTestMutation(t, resourceTestKey('D'), http.MethodDelete, routeEndpointKey, []int64{id, keyID}, expectedRevisionCanonical{ExpectedRevision: "1"})
	if _, err := env.repository.DeleteEndpointKey(ctx, user, id, keyID, mutation, 1); err != nil {
		t.Fatal(err)
	}
	current, err := env.repository.reviewEndpointDeletion(ctx, user, id)
	if err != nil || current.KeyCount != old.KeyCount || current.Revision != old.Revision || current.Scope == old.Scope {
		t.Fatalf("replacement missed: %+v -> %+v, %v", old, current, err)
	}
}

func TestEndpointReviewQueryAndLegacyReceipts(t *testing.T) {
	env := newResourceTestEnvironment(t)
	user := env.seedUser(t, "endpoint-legacy-review")
	endpoint := env.createEndpoint(t, user, resourceTestKey('A'))
	id := resourceTestID(t, endpoint.ID)
	registrar := &resourceTestRegistrar{}
	if err := RegisterRoutes(registrar, env.repository); err != nil {
		t.Fatal(err)
	}
	path := "/api/endpoints/" + endpoint.ID
	params := map[string]string{"id": endpoint.ID}
	principal := UserPrincipal{UserID: user}
	for _, query := range []string{"?view=", "?view=other", "?view=deletion&view=deletion", "?view=deletion&page=1"} {
		result := resourceHTTPCall(t, registrar.handlers["GET "+routeEndpoint], principal, http.MethodGet, path+query, "", "", params)
		if result.Code != http.StatusBadRequest {
			t.Fatalf("review %s returned %d", query, result.Code)
		}
	}
	mutation := resourceTestMutation(t, resourceTestKey('B'), http.MethodDelete, routeEndpoint, []int64{id}, expectedRevisionCanonical{ExpectedRevision: "1"})
	if _, err := env.repository.DeleteEndpoint(context.Background(), user, id, mutation, 1); err != nil {
		t.Fatal(err)
	}
	result := resourceHTTPCall(t, registrar.handlers["DELETE "+routeEndpoint], principal, http.MethodDelete, path, `{"expected_revision":"1"}`, resourceTestKey('B'), params)
	if result.Code != http.StatusNoContent {
		t.Fatalf("legacy replay returned %d", result.Code)
	}
}
