package app

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/auth"
)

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

func TestStewardActionsFollowTheDisplayedAccount(t *testing.T) {
	f := newActivityWireFixture(t)
	ordinary, five, six := f.users[0], f.users[2], f.users[3]
	send := func(actor imageBrowserUser, method, path, displayed string, want int) {
		t.Helper()
		headers := map[string]string{"Origin": "http://" + f.cfg.UserHost, "Content-Type": "application/json"}
		if displayed != "" {
			headers["X-Expected-User-ID"] = displayed
		}
		body := ""
		if method != "GET" {
			body = "{}"
			headers["Idempotency-Key"] = "steward-model-quota-write"
		}
		r := testApplicationRequest(t, f.app.Load().handler, method, f.cfg.UserHost, path, body, []*http.Cookie{actor.Cookie}, headers)
		if r.Code != want || (want == 409 && !strings.Contains(r.Body.String(), `"account_changed"`)) {
			t.Errorf("%s %s as level %d returned %d, want %d and the corresponding error", method, path, actor.Level, r.Code, want)
		}
	}
	const limits = "/api/steward/donations/1/keys/1/model-limits"
	for _, pair := range [][2]imageBrowserUser{{five, six}, {six, five}} {
		current, previous := pair[0], pair[1]
		send(current, "PUT", limits, previous.ID, 409)
		send(current, "GET", limits, previous.ID, 409)
		send(current, "GET", "/api/steward/abuse-audit/shared-browsers", previous.ID, 409)
		send(current, "POST", "/api/steward/charity-models/1/bindings/batch", previous.ID, 409)
		send(current, "GET", "/api/steward/ai/chat", previous.ID, 409)
	}
	// Matching the displayed account never grants a missing permission.
	const list = "/api/steward/donations"
	send(ordinary, "GET", list, ordinary.ID, 403)
	send(six, "GET", list, six.ID, 200)
	send(six, "GET", list, "", 200)
	rewardRequest(t, f, "GET", list, "", "", 400, ordinary.ID, ordinary.ID)
}

func TestPersonalReadsFollowTheDisplayedAccount(t *testing.T) {
	f := newActivityWireFixture(t)
	current, previous := f.users[0].ID, f.users[1].ID
	const history = "/api/credits/history?page=1&page_size=20&asset_type=all&direction=expense"
	for _, path := range []string{
		history, "/api/issues?state=current&page=1&page_size=20", "/api/issues?state=closed&page=1&page_size=20",
		"/api/charity/models?view=has_usable_model", "/api/charity/models?view=donation_intake",
		"/api/charity/models?view=catalog&page=1&page_size=50", "/api/charity/leaderboard",
		"/api/home/game-summary", "/api/inactivity-policy/status", "/api/me/usage",
	} {
		rewardRequest(t, f, "GET", path, "", "", 409, previous)
	}
	rewardRequest(t, f, "GET", history, "", "", 400, current, current)
	for _, path := range []string{history, "/api/issues?state=current&page=1&page_size=20", "/api/inactivity-policy/status"} {
		rewardRequest(t, f, "GET", path, "", "", 200, current)
		rewardRequest(t, f, "GET", path, "", "", 200)
	}
}

func TestRefusedProfileStillObservesTheAuthenticatedBrowser(t *testing.T) {
	f := newActivityWireFixture(t)
	first, second := f.users[0], f.users[1]
	get := func(path, expected string, want int, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		t.Helper()
		response := testApplicationRequest(t, f.app.Load().handler, "GET", f.cfg.UserHost, path, "", cookies, map[string]string{"X-Expected-User-ID": expected})
		if response.Code != want {
			t.Fatalf("%s status %d, want %d", path, response.Code, want)
		}
		for _, cookie := range response.Result().Cookies() {
			if cookie.Name != auth.BrowserAuditCookieName {
				t.Fatalf("%s set a non-audit cookie", path)
			}
		}
		return response
	}
	// Bootstrap discovers the actual login, regardless of the open page.
	initial := get("/api/session", second.ID, 200, first.Cookie)
	var envelope struct {
		User struct {
			ID string `json:"id"`
		} `json:"user"`
	}
	if err := json.Unmarshal(initial.Body.Bytes(), &envelope); err != nil || envelope.User.ID != first.ID {
		t.Fatal("session does not describe the signed-in user")
	}
	browser := responseCookieNamed(t, initial, auth.BrowserAuditCookieName)
	rejected := get("/api/me", first.ID, 409, second.Cookie, browser)
	if !strings.Contains(rejected.Body.String(), `"account_changed"`) || strings.Contains(rejected.Body.String(), `"user":`) {
		t.Fatal("a stale page should receive only an account change error")
	}
	// Claiming a third account must not add that user to the review.
	get("/api/me", f.users[2].ID, 409, second.Cookie, browser)
	var members, actual int
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(browser.Value)))
	const counts = `SELECT count(*), count(CASE WHEN user_id IN (?,?) THEN 1 END)
		FROM browser_associations WHERE browser_digest=?`
	if err := f.store.DB().QueryRow(counts, first.ID, second.ID, digest).Scan(&members, &actual); err != nil || members != 2 || actual != 2 {
		t.Fatalf("want only the two authenticated accounts, got %d total, %d actual: %v", members, actual, err)
	}
	get("/api/me", second.ID, 200, second.Cookie, browser)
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
