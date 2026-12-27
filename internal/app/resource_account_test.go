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

func TestLogReadsFollowTheDisplayedAccount(t *testing.T) {
	f := newActivityWireFixture(t)
	current, previous := f.users[0].ID, f.users[1].ID
	for _, root := range []string{"/api", "/api/steward"} {
		for _, path := range []string{
			"/logs?page=1&page_size=20", "/logs/req_AAAAAAAAAAAAAAAAAAAAAA",
			"/logs/export.csv", "/logs/export.json", "/log-searches/abc",
		} {
			rewardRequest(t, f, "GET", root+path, "", "", 409, previous)
		}
		rewardRequest(t, f, "DELETE", root+"/log-searches/abc", "", "", 409, previous)
	}
	for _, extra := range []string{"/source", "/headers", "/attempts/1/headers", "/attempts/1/errors", "/attempts/1/errors/1"} {
		rewardRequest(t, f, "GET", "/api/steward/logs/req_AAAAAAAAAAAAAAAAAAAAAA"+extra, "", "", 409, previous)
	}
	rewardRequest(t, f, "GET", "/api/steward/diagnostics", "", "", 409, previous)
	path := "/api/logs?page=1&page_size=20"
	rewardRequest(t, f, "GET", path, "", "", 400, current, current)
	rewardRequest(t, f, "GET", path, "", "", 200, current)
	rewardRequest(t, f, "GET", path, "", "", 200)
}

func TestDonationHistoryCannotFollowANewLogin(t *testing.T) {
	f := newActivityWireFixture(t)
	current, previous := f.users[0].ID, f.users[1].ID
	const key = "donation-account-history-batch"
	const batch = "/api/donations/history/batch"
	const hide = `{"action":"hide","status":null,"q":"","cursor":null}`
	const restore = `{"action":"restore","status":"expired","q":"example","cursor":null}`

	// A batch can select another owner's entire history even without an ID.
	for _, body := range []string{hide, restore} {
		rewardRequest(t, f, "POST", batch, body, key, 409, previous)
	}
	rewardRequest(t, f, "POST", batch, hide, key, 400, current, current)
	for _, path := range []string{
		"/api/donations?view=history", "/api/donations/1", "/api/donations/1/keys",
		"/api/donations/1/uses", "/api/donations/1/keys/1/model-limits", "/api/donations/1/keys/1/recurring-limits",
	} {
		rewardRequest(t, f, "GET", path, "", "", 409, previous)
	}
	for _, path := range []string{
		"/api/donations", "/api/donations/1/uses", "/api/donations/1/withdraw", "/api/donations/1/terminate",
		"/api/donations/1/keys/1/failure-streak-reset", "/api/donations/1/uses/1/rate-limit-release/status",
	} {
		rewardRequest(t, f, "POST", path, "", key, 409, previous)
	}
	rewardRequest(t, f, "PUT", "/api/donations/1/history", "", key, 409, previous)
	rewardRequest(t, f, "PATCH", "/api/donations/1", "", key, 409, previous)
	rewardRequest(t, f, "PATCH", "/api/donations/1/keys/1/failure-policy", "", key, 409, previous)
	rewardRequest(t, f, "DELETE", "/api/donations/1/uses/1/pending", "", key, 409, previous)

	for range 2 {
		result := rewardRequest(t, f, "POST", batch, hide, key, 200, current)
		if result["changed_count"] != "0" || result["scanned_count"] != "0" || result["next_cursor"] != nil {
			t.Fatal("empty history should have no matching items or additional steps")
		}
		rewardRequest(t, f, "POST", batch, hide, key, 409, previous)
	}
}
