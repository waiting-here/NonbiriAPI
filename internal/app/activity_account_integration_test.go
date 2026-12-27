package app

import (
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/activities"
)

func TestActivitiesFollowTheAccountThatOpenedThePage(t *testing.T) {
	f := newActivityWireFixture(t)
	if err := f.store.SetSiteConfigValue("site_timezone_offset_minutes", "0"); err != nil {
		t.Fatal(err)
	}
	const config = "/admin/api/activities/config"
	cfg := f.call("GET", config, nil, f.adminCookie, true)
	f.call("PATCH", config, map[string]any{
		"expected_revision": cfg["revision"], "master_enabled": true, "loan_enabled": true,
		"welfare": activities.WelfareConfig{Enabled: true, Threshold: "100000000", Cap: "0"},
	}, f.adminCookie, true)
	current, previous := f.users[0].ID, f.users[1].ID
	const page = "/api/activities"
	const loans = page + "/loans?page=1&page_size=20"
	for _, path := range []string{page, page + "/thursday", loans, "/api/events"} {
		rewardRequest(t, f, "GET", path, "", "", 409, previous)
	}
	state := rewardRequest(t, f, "GET", page, "", "", 200, current)
	welfare, ok := state["welfare"].(map[string]any)
	if !ok || welfare["site_day"] == nil {
		t.Fatal("missing welfare day")
	}
	day := wireBody(t, map[string]any{"expected_site_day": welfare["site_day"]})
	const claim = page + "/welfare/claims"
	const pledge = page + "/thursday/contributions"
	const period = `{"period_id":"thu_AAAAAAAAAAAAAAAAAAAAAA","expected_revision":"1"}`
	const claimKey = "check-claim-account-0001"
	const pledgeKey = "check-pledge-account-0001"
	for _, suffix := range []string{"", "/status"} {
		rewardRequest(t, f, "POST", claim+suffix, day, claimKey, 409, previous)
		rewardRequest(t, f, "POST", pledge+suffix, period, pledgeKey, 409, previous)
	}
	if rewardRequest(t, f, "POST", claim+"/status", day, claimKey, 200, current)["status"] != "not_recorded" {
		t.Fatal("mismatched account recorded a welfare claim")
	}
	rewardRequest(t, f, "POST", claim, day, claimKey, 200, current)
	if rewardRequest(t, f, "POST", claim+"/status", day, claimKey, 200, current)["status"] != "applied" {
		t.Fatal("correct account cannot confirm its claim")
	}
	if rewardRequest(t, f, "POST", pledge+"/status", period, pledgeKey, 200, current)["status"] != "not_recorded" {
		t.Fatal("mismatched account recorded a contribution")
	}
	const loan = page + "/loan"
	const tier = `{"tier":"1"}`
	const loanKey = "check-loan-account-0001"
	rewardRequest(t, f, "POST", loan+"/quote", tier, "", 409, previous)
	quote := rewardRequest(t, f, "POST", loan+"/quote", tier, "", 200, current)
	body := wireBody(t, map[string]any{"quote_token": quote["quote_token"]})
	rewardRequest(t, f, "POST", loan, body, loanKey, 409, previous)
	count := func() int {
		t.Helper()
		items, ok := rewardRequest(t, f, "GET", loans, "", "", 200, current)["data"].([]any)
		if !ok {
			t.Fatal("missing loan history")
		}
		return len(items)
	}
	if count() != 0 {
		t.Fatal("the new account received an unintended loan")
	}
	rewardRequest(t, f, "POST", loan, body, loanKey, 201, current)
	if count() != 1 {
		t.Fatal("the original confirmation did not produce a single loan")
	}
}
