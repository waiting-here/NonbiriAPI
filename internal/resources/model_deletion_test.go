package resources

import (
	"context"
	"net/http"
	"testing"
)

func TestModelRemovalChecksReviewedBindings(t *testing.T) {
	env := newResourceTestEnvironment(t)
	userID := env.seedUser(t, "model-delete-review")
	registrar := &resourceTestRegistrar{}
	if err := RegisterRoutes(registrar, env.repository); err != nil {
		t.Fatal(err)
	}
	remove := func(id, body string, key byte, want int) {
		t.Helper()
		response := resourceHTTPCall(t, registrar.handlers["DELETE "+routeModel], UserPrincipal{UserID: userID}, http.MethodDelete,
			"/api/models/"+id, body, resourceTestKey(key), map[string]string{"id": id})
		if response.Code != want {
			t.Fatalf("delete %s with %s got %d, want %d: %s", id, body, response.Code, want, response.Body)
		}
	}

	const empty = `{"expected_revision":"1","expected_binding_revision":"0"}`
	const one = `{"expected_revision":"1","expected_binding_revision":"1"}`
	model := env.createModel(t, userID, resourceTestKey('A'), "example", "in-use")
	modelID := resourceTestID(t, model.ID)
	endpoint := env.createEndpoint(t, userID, resourceTestKey('B'))
	endpointID := resourceTestID(t, endpoint.ID)
	key := env.createEndpointKey(t, userID, endpointID, resourceTestKey('C'))
	keyID := resourceTestID(t, key.ID)
	createDeletionTestCandidate(t, env, userID, endpointID, keyID, resourceTestKey('D'), "upstream")
	addDeletionTestBindings(t, env, userID, modelID, 0, resourceTestKey('E'),
		[]BindingSelection{{EndpointKeyID: keyID, UpstreamModelID: "upstream"}})

	for _, invalid := range []string{`null`, `"01"`, `"-1"`, `""`, `1`, `"9223372036854775808"`} {
		remove(model.ID, `{"expected_revision":"1","expected_binding_revision":`+invalid+`}`, 'F', http.StatusBadRequest)
	}
	remove(model.ID, empty, 'G', http.StatusConflict)
	remove(model.ID, `{"expected_revision":"2","expected_binding_revision":"1"}`, 'H', http.StatusConflict)
	bindings, err := env.repository.ListBindings(context.Background(), userID, modelID)
	if err != nil || bindings.BindingRevision != "1" || len(bindings.Bindings) != 1 {
		t.Fatalf("failed review changed bindings: %+v, %v", bindings, err)
	}
	remove(model.ID, one, 'I', http.StatusNoContent)
	remove(model.ID, one, 'I', http.StatusNoContent)
	remove(model.ID, empty, 'I', http.StatusConflict)
	unused := env.createModel(t, userID, resourceTestKey('J'), "example", "empty")
	remove(unused.ID, empty, 'K', http.StatusNoContent)

	// Old clients and their existing receipts use a body without a binding revision.
	legacy := env.createModel(t, userID, resourceTestKey('L'), "example", "legacy")
	legacyID := resourceTestID(t, legacy.ID)
	mutation := resourceTestMutation(t, resourceTestKey('M'), http.MethodDelete, routeModel,
		[]int64{legacyID}, expectedRevisionCanonical{ExpectedRevision: "1"})
	if _, err := env.repository.DeleteModel(context.Background(), userID, legacyID, mutation, 1, nil); err != nil {
		t.Fatal(err)
	}
	remove(legacy.ID, `{"expected_revision":"1"}`, 'M', http.StatusNoContent)
	remove(legacy.ID, empty, 'M', http.StatusConflict)
}
