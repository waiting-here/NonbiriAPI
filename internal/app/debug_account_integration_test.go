package app

import (
	"fmt"
	"testing"
)

func TestDebugFollowsTheAccountThatOpenedThePage(t *testing.T) {
	f := newActivityWireFixture(t)
	current, previous := f.users[0].ID, f.users[1].ID
	const path = "/api/debug/session"
	const key = "debug-session-account-first"
	rewardRequest(t, f, "GET", path, "", "", 409, previous)
	rewardRequest(t, f, "GET", path, "", "", 400, current, current)
	rewardRequest(t, f, "POST", path, "", key, 409, previous)
	if rewardRequest(t, f, "GET", path, "", "", 200, current)["active"] != false {
		t.Fatal("the other account acquired a Debug session")
	}
	rewardRequest(t, f, "POST", path, "", key, 201, current)
	session := rewardRequest(t, f, "GET", path, "", "", 200, current)
	if session["active"] != true || session["mode"] != "dry" {
		t.Fatal("the current account could not start a dry session")
	}
	rewardRequest(t, f, "GET", "/api/debug/events", "", "", 409, previous)
	rewardRequest(t, f, "POST", path, "", key, 409, previous)
	mode := fmt.Sprintf(`{"expected_revision":%q,"mode":"live","live_confirmation":true}`, session["revision"])
	body := fmt.Sprintf(`{"expected_revision":%q,"confirm_inflight":true}`, session["revision"])
	rewardRequest(t, f, "PUT", path+"/mode", mode, "debug-session-account-mode", 409, previous)
	rewardRequest(t, f, "POST", path+"/replace", body, "debug-session-account-replace", 409, previous)
	rewardRequest(t, f, "POST", path+"/stop", body, "debug-session-account-stop", 409, previous)
	again := rewardRequest(t, f, "GET", path, "", "", 200)
	if again["id"] != session["id"] || again["revision"] != session["revision"] || again["mode"] != "dry" {
		t.Fatal("a stale page changed the active session")
	}
	rewardRequest(t, f, "POST", path+"/stop", body, "debug-session-account-stop", 204, current)
	if rewardRequest(t, f, "GET", path, "", "", 200, current)["active"] != false {
		t.Fatal("the current account could not stop its session")
	}
}
