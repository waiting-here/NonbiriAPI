package app

import "testing"

func TestPersonalResourcesFollowTheDisplayedAccount(t *testing.T) {
	f := newActivityWireFixture(t)
	current, previous := f.users[0].ID, f.users[1].ID
	for _, path := range []string{
		"/api/endpoints", "/api/endpoint-create-options", "/api/endpoints/1/keys", "/api/model-preflight",
		"/api/models?limit=100", "/api/models/1/bindings", "/api/models/1/binding-candidates",
		"/api/connections", "/api/credentials/1/versions", "/api/discovery-sources/1/models",
		"/api/models/1/request-adaptation", "/api/endpoints/1/request-adaptation",
	} {
		rewardRequest(t, f, "GET", path, "", "", 409, previous)
	}
	const key = "personal-resource-account-first"
	for _, path := range []string{
		"/api/endpoints", "/api/endpoints/1/keys", "/api/endpoints/1/keys/1/models/refresh",
		"/api/models/1/bindings/batch", "/api/connections", "/api/discovery-sources/1/refresh",
		"/api/resource-operation-status",
	} {
		rewardRequest(t, f, "POST", path, "", key, 409, previous)
	}
	const body = `{"provider":"local","model":"draft"}`
	const path = "/api/models"
	rewardRequest(t, f, "POST", path, body, key, 409, previous)
	rewardRequest(t, f, "POST", path, body, key, 400, current, current)
	if len(rewardRequest(t, f, "GET", path, "", "", 200, current)["data"].([]any)) != 0 {
		t.Fatal("the stale page added a model")
	}
	rewardRequest(t, f, "POST", path, body, key, 201, current)
	rewardRequest(t, f, "POST", path, body, key, 409, previous)
	rewardRequest(t, f, "POST", path, body, key, 201, current)
	if len(rewardRequest(t, f, "GET", path, "", "", 200)["data"].([]any)) != 1 {
		t.Fatal("the original receipt did not resolve to one saved model")
	}
}
