package adminusers

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/managementlog"
)

func TestStewardPermissionReceiptDistinguishesLaterReversal(t *testing.T) {
	f, manager := newStewardUsersFixture(t)
	target := f.seedUser("grant-target", false)
	peer := f.seedUser("other-steward", false)
	level := func(id int64, n int) {
		t.Helper()
		if _, err := f.store.DB().Exec("UPDATE users SET level=? WHERE id=?", n, id); err != nil {
			t.Fatal(err)
		}
	}
	level(target, 5)
	level(peer, 6)
	const key = "policy-change-checked-001"
	const field = "users.rpm_limit_max"
	payload := func(revision, amount string) string {
		t.Helper()
		p := authz.DefaultStewardPermissions(5)
		p.Limits[field] = amount
		data, err := json.Marshal(map[string]any{"expected_revision": revision, "permissions": p.Permissions, "limits": p.Limits, "donation_scope": p.DonationScope})
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	body := payload("0", "800")
	check := func(who int64, data string, want int, status, revision, rpm string) {
		t.Helper()
		resp := stewardUserRequest(t, f, who, target, "POST", routeStewardPermissionStatus, "", data, key)
		if resp.Code != want {
			t.Fatalf("lookup %d expected %d: %s", resp.Code, want, resp.Body)
		}
		if want != 200 {
			return
		}
		var out struct {
			Status string                   `json:"status"`
			Policy authz.StewardPermissions `json:"policy"`
		}
		if err := json.Unmarshal(resp.Body.Bytes(), &out); err != nil || out.Status != status || out.Policy.Revision != revision || out.Policy.Limits[field] != rpm {
			t.Fatalf("lookup got %s %v", resp.Body, err)
		}
	}
	put := func(who int64, data, identity string) {
		t.Helper()
		resp := stewardUserRequest(t, f, who, target, "PUT", routeStewardPermissions, "", data, identity)
		if resp.Code != 200 {
			t.Fatalf("policy save %d %s", resp.Code, resp.Body)
		}
	}
	check(manager, body, 200, "not_recorded", "0", "4096")
	check(target, body, 403, "", "", "")
	check(manager, "{}", 400, "", "", "")
	put(manager, body, key)
	check(manager, body, 200, "applied", "1", "800")
	check(manager, payload("0", "801"), 409, "", "", "")
	check(manager, payload("1", "800"), 409, "", "", "")
	check(peer, body, 200, "not_recorded", "1", "800")
	put(peer, payload("1", "4096"), "another-policy-change-002")
	check(manager, body, 200, "applied", "2", "4096")
	// Even an exact replay must not restore a change a later editor undid.
	put(manager, body, key)
	check(manager, body, 200, "applied", "2", "4096")
	var count int
	if err := f.store.ReadDB().QueryRow("SELECT count(*) FROM steward_permission_audits WHERE user_id=?", target).Scan(&count); err != nil || count != 2 {
		t.Fatalf("audit count %d %v", count, err)
	}
	level(manager, 5)
	check(manager, body, 403, "", "", "")
	level(manager, 6)
	level(target, 4)
	check(manager, body, 403, "", "", "")
	for _, route := range []string{routeStewardPermissionStatus, roleSteward.route(routeStewardPermissionStatus)} {
		if _, write := managementlog.DescribeRoute("POST", route); write {
			t.Fatalf("receipt recorded as grant: %s", route)
		}
	}
}

func TestPerUserStewardPermissionsDelegationBoundsAndRevokedReplay(t *testing.T) {
	f, manager := newStewardUsersFixture(t)
	actor := f.seedUser("configured-steward", false)
	target := f.seedUser("managed-member", false)
	if _, err := f.store.DB().Exec(`UPDATE users SET level=5 WHERE id=?`, actor); err != nil {
		t.Fatal(err)
	}
	policy := authz.DefaultStewardPermissions(5)
	put := func(who int64, revision string, key string, want int) {
		t.Helper()
		b, _ := json.Marshal(map[string]any{"expected_revision": revision, "permissions": policy.Permissions, "limits": policy.Limits, "donation_scope": policy.DonationScope})
		got := stewardUserRequest(t, f, who, actor, "PUT", routeStewardPermissions, "", string(b), strings.Repeat(key, 22))
		if got.Code != want {
			t.Fatalf("policy PUT=%d want %d: %s", got.Code, want, got.Body)
		}
	}
	policy.Permissions["users.profile"] = true
	policy.Permissions["users.level"] = true
	policy.Permissions["users.balance"] = true
	policy.Limits["users.rpm_limit_max"] = "10"
	put(manager, "0", "A", 200)
	put(actor, "1", "B", 403)
	patch := func(body, key string, want int) {
		t.Helper()
		got := stewardUserRequest(t, f, actor, target, "PATCH", routeUser, "", body, strings.Repeat(key, 22))
		if got.Code != want {
			t.Fatalf("profile=%d want %d: %s", got.Code, want, got.Body)
		}
	}
	patch(`{"mode":"profile","expected_revision":"1","rpm_limit":"11"}`, "C", 403)
	patch(`{"mode":"profile","expected_revision":"1","level":5}`, "D", 403)
	body := `{"mode":"profile","expected_revision":"1","lang":"en","rpm_limit":"10"}`
	patch(body, "E", 200)
	policy.Permissions["users.profile"] = false
	put(manager, "1", "F", 200)
	patch(body, "E", 403)
	put(manager, "0", "G", 409)
	var audits int
	if err := f.store.DB().QueryRow(`SELECT COUNT(*) FROM steward_permission_audits WHERE user_id=?`, actor).Scan(&audits); err != nil || audits != 2 {
		t.Fatal("audit count", audits, err)
	}
	for _, level := range []int{5, 6} {
		if _, err := f.store.DB().Exec(`UPDATE users SET level=? WHERE id=?`, level, target); err != nil {
			t.Fatal(err)
		}
		patch(fmt.Sprintf(`{"mode":"profile","expected_revision":%q,"rpm_limit":"2"}`, f.revision(target)), fmt.Sprint(level), 403)
	}
}
