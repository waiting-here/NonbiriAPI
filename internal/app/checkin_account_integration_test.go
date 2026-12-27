package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func rewardRequest(t *testing.T, f *imageBrowserFixture, method, path, body, key string, status int, expected ...string) map[string]any {
	t.Helper()
	origin := "http://" + f.cfg.UserHost
	req := httptest.NewRequest(method, origin+path, strings.NewReader(body))
	req.AddCookie(f.users[0].Cookie)
	if method != http.MethodGet {
		req.Header.Set("Origin", origin)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	for _, id := range expected {
		req.Header.Add("X-Expected-User-ID", id)
	}
	r := httptest.NewRecorder()
	f.app.Load().handler.ServeHTTP(r, req)
	if r.Code != status || (status == http.StatusConflict && !strings.Contains(r.Body.String(), `"account_changed"`)) {
		t.Fatalf("%s %s: got %d, want %d with the expected error code", method, path, r.Code, status)
	}
	if len(expected) > 0 && len(r.Header().Values("Set-Cookie")) > 0 {
		t.Errorf("bound request to %s can reinstall the old cookie", path)
	}
	if status != http.StatusOK || path == "/api/rewards/assets" {
		return nil
	}
	var result map[string]any
	if err := json.Unmarshal(r.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	return result
}

func TestCheckinsFollowTheAccountThatOpenedThePage(t *testing.T) {
	f := newActivityWireFixture(t)
	if err := f.store.SetSiteConfigValue("site_timezone_offset_minutes", "0"); err != nil {
		t.Fatal(err)
	}
	const config = "/admin/api/site-config"
	rev := f.call("GET", config, nil, f.adminCookie, true)["revision"]
	f.call("PATCH", config, map[string]any{
		"expected_revision": rev,
		"values": map[string]any{
			"checkin_mode": "enabled", "game_checkin_mode": "enabled", "checkin_mutually_exclusive": true,
			"checkin_award_min_milli": "1", "checkin_award_max_milli": "1",
			"game_checkin_award_min_milli": "2", "game_checkin_award_max_milli": "2",
			"credits_cap_milli": "0", "game_credits_cap_milli": "0",
		},
	}, f.adminCookie, true)
	current, previous := f.users[0].ID, f.users[1].ID
	const general, game = "/api/checkin", "/api/checkin/game"
	for _, path := range []string{general, game} {
		for _, method := range []string{"GET", "POST"} {
			rewardRequest(t, f, method, path, "", "", 409, previous)
			rewardRequest(t, f, method, path, "", "", 400, current, current)
		}
		if state := rewardRequest(t, f, "GET", path, "", "", 200, current); state["checked_in_today"] != false || state["blocked_by_other_checkin"] == true {
			t.Fatal("an account mismatch used today's choice", path)
		}
	}
	rewardRequest(t, f, "POST", game, "", "", 200, current)
	if rewardRequest(t, f, "GET", game, "", "", 200, current)["checked_in_today"] != true ||
		rewardRequest(t, f, "GET", general, "", "", 200)["blocked_by_other_checkin"] != true {
		t.Fatal("the correct account did not retain its game check-in")
	}
}

func TestRewardReadsFollowTheAccountThatOpenedThePage(t *testing.T) {
	f := newActivityWireFixture(t)
	if err := f.store.SetSiteConfigValue("site_timezone_offset_minutes", "0"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.DB().Exec("UPDATE site_config SET value='1' WHERE key='activities_enabled'"); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/api/attendance/entry", "/api/attendance?page=1&page_size=10", "/api/rewards/assets", "/api/rewards/history"} {
		t.Run(path, func(t *testing.T) {
			rewardRequest(t, f, "GET", path, "", "", 409, f.users[1].ID)
			rewardRequest(t, f, "GET", path, "", "", 200, f.users[0].ID)
		})
	}
}
