package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/activities"
)

func TestActivityParticipantClockThroughUserStation(t *testing.T) {
	now := time.Date(2032, 5, 20, 10, 30, 45, 0, time.UTC)
	f := newGameWireFixtureWithClock(t, func() time.Time { return now })
	page := testApplicationRequest(t, f.app.handler, http.MethodGet, auditUserHost, "/api/activities", "", f.cookies, nil)
	var snapshot activities.ActivitiesSnapshot
	if err := json.Unmarshal(page.Body.Bytes(), &snapshot); err != nil || page.Code != http.StatusOK {
		t.Fatalf("GET activities: %d %s", page.Code, page.Body)
	}
	if snapshot.Thursday.ServerNow != now.Unix() {
		t.Fatalf("activity clock=%d, want %d", snapshot.Thursday.ServerNow, now.Unix())
	}
}

func TestActivityParticipantReceiptsThroughUserStation(t *testing.T) {
	f := newDuelWireFixture(t)
	if err := f.store.SetSiteConfigValue("site_timezone_offset_minutes", "0"); err != nil {
		t.Fatal(err)
	}
	const configPath = "/admin/api/activities/config"
	var cfg activities.ActivitiesConfig
	if err := json.Unmarshal(f.admin(http.MethodGet, configPath, nil, 200).Body.Bytes(), &cfg); err != nil {
		t.Fatal(err)
	}
	f.admin(http.MethodPatch, configPath, map[string]any{
		"expected_revision": cfg.Revision, "master_enabled": true,
		"welfare": activities.WelfareConfig{Enabled: true, Threshold: "100000000", Cap: "0"},
	}, 200)
	var snap activities.ActivitiesSnapshot
	page := f.call(0, http.MethodGet, "/api/activities", nil, false)
	if err := json.Unmarshal(page.Body.Bytes(), &snap); err != nil || snap.Welfare.SiteDay == "" || snap.Welfare.State != "empty" {
		t.Fatalf("welfare not ready: %v %s", err, page.Body)
	}
	const claim = "/api/activities/welfare/claims"
	const key = "claim-check-via-user-station"
	headers := map[string]string{"Content-Type": "application/json", "Origin": "http://" + auditUserHost, "Idempotency-Key": key}
	post := func(seat int, route, body string) map[string]string {
		t.Helper()
		out := testApplicationRequest(t, f.app.handler, http.MethodPost, auditUserHost, route, body, []*http.Cookie{f.userCookies[seat]}, headers)
		var result map[string]string
		if out.Code != http.StatusOK || json.Unmarshal(out.Body.Bytes(), &result) != nil || out.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("POST %s %d %s", route, out.Code, out.Body)
		}
		return result
	}
	body := fmt.Sprintf(`{"expected_site_day":%q}`, snap.Welfare.SiteDay)
	if r := post(0, claim+"/status", body); len(r) != 1 || r["status"] != "not_recorded" {
		t.Fatal(r)
	}
	if r := post(0, claim, body); r["awarded"] != "0" {
		t.Fatal(r)
	}
	if r := post(0, claim+"/status", body); len(r) != 3 || r["status"] != "applied" || r["awarded"] != "0" || r["site_day"] != snap.Welfare.SiteDay {
		t.Fatal(r)
	}
	if r := post(1, claim+"/status", body); len(r) != 1 || r["status"] != "not_recorded" {
		t.Fatal(r)
	}
	if r := post(1, "/api/activities/thursday/contributions/status", `{"period_id":"thu_AAAAAAAAAAAAAAAAAAAAAA","expected_revision":"1"}`); len(r) != 1 || r["status"] != "not_recorded" {
		t.Fatal(r)
	}
}
