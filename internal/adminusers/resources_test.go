package adminusers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
	"github.com/waiting-here/NonbiriAPI/internal/managementlog"
	"github.com/waiting-here/NonbiriAPI/internal/rewards"
)

func TestResourceAdjustmentStatusReadsOnlyTheOriginalReceipt(t *testing.T) {
	f := newAdminUsersFixture(t)
	target := f.seedUser("supply-owner", false)
	other := f.seedUser("another-owner", false)
	const route = routeUserResources + "/status"
	const key = "supply-original-receipt-001"
	const body = `{"asset":"lake:coins","direction":"increase","quantity":"7","expected_quantity":"0","reason":"Missing event grant"}`
	check := func(id int64, raw string, want int, status string) {
		t.Helper()
		r := f.request("POST", route, fmt.Sprintf("/admin/api/users/%d/resources/status", id), raw, id, key)
		if r.Code != want || (want == 200 && strings.TrimSpace(r.Body.String()) != fmt.Sprintf(`{"status":%q}`, status)) {
			t.Fatalf("status response %d %s, want %d %s", r.Code, r.Body, want, status)
		}
	}
	records := func() (int, int64) {
		t.Helper()
		var count int
		var expires int64
		if err := f.store.ReadDB().QueryRow("SELECT count(*),COALESCE(max(expires_at),0) FROM idempotency_records").Scan(&count, &expires); err != nil {
			t.Fatal(err)
		}
		return count, expires
	}
	initial, _ := records()
	check(target, body, 200, "not_recorded")
	if count, _ := records(); count != initial {
		t.Fatalf("status check created a receipt: %d -> %d", initial, count)
	}
	write := f.request("PATCH", routeUserResources, fmt.Sprintf("/admin/api/users/%d/resources", target), body, target, key)
	if write.Code != 200 {
		t.Fatal(write.Code, write.Body)
	}
	count, expires := records()
	if count != initial+1 || expires != adminUsersTestNow+idempotency.ReplayWindowSeconds {
		t.Fatal(count, expires)
	}
	check(target, body, 200, "applied")
	check(other, body, 409, "")
	check(target, strings.Replace(body, "event", "weekly", 1), 409, "")
	check(target, strings.Replace(body, `"7"`, `"4"`, 1), 409, "")
	check(target, strings.Replace(body, "increase", "decrease", 1), 409, "")
	check(target, strings.Replace(body, "lake:coins", "lake:xp", 1), 409, "")
	check(target, strings.Replace(body, `"0"`, `"7"`, 1), 409, "")
	check(target, strings.Replace(body, "Missing event grant", "", 1), 400, "")
	if n, e := records(); n != count || e != expires {
		t.Fatalf("receipt changed after reads: %d, %d", n, e)
	}
	f.service.now = func() time.Time { return time.Unix(expires-1, 0) }
	check(target, body, 200, "applied")
	f.service.now = func() time.Time { return time.Unix(expires, 0) }
	check(target, body, 200, "not_recorded")
	if n, e := records(); n != count || e != expires {
		t.Fatalf("expiry was moved or deleted: %d, %d", n, e)
	}
	for _, pattern := range []string{route, roleSteward.route(route)} {
		if _, write := managementlog.DescribeRoute("POST", pattern); write {
			t.Fatalf("status read billed as write: %s", pattern)
		}
	}
	if got := authz.StewardRoutePermission("POST", roleSteward.route(route)); got != "users.resources" {
		t.Fatalf("status permission %q", got)
	}
}

func TestManagedResourcesAuthorityReplayAndAudit(t *testing.T) {
	for _, asset := range []string{"lake:coins", "whale:pearls", "whale:conch_shards"} {
		t.Run(asset, func(t *testing.T) { testResourceAuthorityReplayAndAudit(t, asset) })
	}
}
func testResourceAuthorityReplayAndAudit(t *testing.T, asset string) {
	f, manager := newStewardUsersFixture(t)
	member := f.seedUser("resource-member", false)
	trainee := f.seedUser("resource-trainee", false)
	if _, err := f.store.DB().Exec("UPDATE users SET level=5 WHERE id=?", trainee); err != nil {
		t.Fatal(err)
	}
	history := managementlog.New(f.store.DB(), f.store.ReadDB())
	for i := range f.registrar.routes {
		route := &f.registrar.routes[i]
		original, method, pattern := route.handler, route.method, route.pattern
		route.handler = func(w http.ResponseWriter, r *http.Request, p AdminPrincipal) {
			history.Wrap(method, pattern, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if err := managementlog.SetIdentity(r.Context(), f.store.DB(), p.UserID, managementlog.SourceWeb); err != nil {
					t.Fatal(err)
				}
				original(w, r, p)
			})).ServeHTTP(w, r)
		}
	}
	read := stewardUserRequest(t, f, trainee, member, "GET", routeUserResources, "", "", "")
	if read.Code != 200 || !strings.Contains(read.Body.String(), fmt.Sprintf(`"id":%q`, asset)) || strings.Contains(read.Body.String(), `"id":"general"`) {
		t.Fatal(read.Code, read.Body)
	}
	body := fmt.Sprintf(`{"asset":%q,"direction":"increase","quantity":"10","expected_quantity":"0","reason":"Correct missing event grant"}`, asset)
	write := func(actor, target int64, body, key string, want int) string {
		t.Helper()
		r := stewardUserRequest(t, f, actor, target, "PATCH", routeUserResources, "", body, key)
		if r.Code != want {
			t.Fatalf("resource PATCH=%d want %d: %s", r.Code, want, r.Body)
		}
		return r.Body.String()
	}
	key := "resource-adjust-first-0001"
	status := func(actor int64, want int, expected string) {
		t.Helper()
		r := stewardUserRequest(t, f, actor, member, "POST", routeUserResources+"/status", "", body, key)
		if r.Code != want || (want == 200 && strings.TrimSpace(r.Body.String()) != fmt.Sprintf(`{"status":%q}`, expected)) {
			t.Fatalf("unexpected adjustment status %d: %s", r.Code, r.Body)
		}
	}
	status(trainee, 403, "")
	write(trainee, member, body, key, 403)
	policy := authz.DefaultStewardPermissions(5)
	policy.Permissions["users.resources"] = true
	put := func(revision, key string) {
		t.Helper()
		b, _ := json.Marshal(map[string]any{"expected_revision": revision, "permissions": policy.Permissions, "limits": policy.Limits, "donation_scope": policy.DonationScope})
		r := stewardUserRequest(t, f, manager, trainee, "PUT", routeStewardPermissions, "", string(b), key)
		if r.Code != 200 {
			t.Fatal(r.Code, r.Body)
		}
	}
	put("0", "resource-policy-grant-0001")
	status(trainee, 200, "not_recorded")
	first := write(trainee, member, body, key, 200)
	status(trainee, 200, "applied")
	status(manager, 200, "not_recorded")
	if again := write(trainee, member, body, key, 200); again != first {
		t.Fatal("replay response changed")
	}
	write(trainee, member, body, "resource-adjust-stale-0001", 409)
	write(trainee, member, strings.Replace(body, asset, "general", 1), "resource-core-forbidden-0001", 400)
	write(trainee, trainee, body, "resource-self-forbidden-0001", 403)
	write(trainee, manager, body, "resource-peer-forbidden-0001", 403)
	policy.Permissions["users.resources"] = false
	put("1", "resource-policy-revoke-0001")
	status(trainee, 403, "")
	write(trainee, member, body, key, 403)
	write(manager, trainee, body, "resource-six-adjust-0001", 200)
	admin := f.request("PATCH", routeUserResources, fmt.Sprintf("/admin/api/users/%d/resources", member), strings.Replace(body, `"expected_quantity":"0"`, `"expected_quantity":"10"`, 1), member, "resource-admin-adjust-0001")
	if admin.Code != 200 {
		t.Fatal(admin.Code, admin.Body)
	}
	var count int
	if err := f.store.DB().QueryRow(`SELECT COUNT(*) FROM management_operations WHERE action='resources.update' AND outcome='succeeded'`).Scan(&count); err != nil || count != 3 {
		t.Fatal("audit/replay count", count, err)
	}

	var auditJSON string
	if err := f.store.DB().QueryRow(`SELECT i.changes FROM management_operation_items i JOIN management_operations o ON o.id=i.operation_id WHERE o.action='resources.update' AND o.outcome='succeeded' ORDER BY o.id LIMIT 1`).Scan(&auditJSON); err != nil {
		t.Fatal(err)
	}
	var changes []managementlog.Change
	if err := json.Unmarshal([]byte(auditJSON), &changes); err != nil {
		t.Fatal(err)
	}
	foundAmount, foundReason := false, false
	for _, change := range changes {
		if change.Field == asset && change.Before != nil && change.After != nil && *change.Before == "0" && *change.After == "10" {
			foundAmount = true
		}
		if change.Field == "reason" && change.After != nil && *change.After == "Correct missing event grant" {
			foundReason = true
		}
	}
	if !foundAmount || !foundReason {
		t.Fatal("missing exact adjustment audit", auditJSON)
	}
	if _, err := f.store.DB().Exec("UPDATE users SET level=5 WHERE id=?", member); err != nil {
		t.Fatal(err)
	}
	policy.Permissions["users.resources"] = true
	put("2", "resource-policy-regrant-0001")
	status(trainee, 403, "")
	write(trainee, member, body, key, 403)
	if _, err := f.store.DB().Exec("UPDATE users SET level=4 WHERE id=?", member); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.DB().Exec("INSERT INTO user_deletion_markers(user_id) VALUES(?)", member); err != nil {
		t.Fatal(err)
	}
	write(trainee, member, body, key, 404)
	status(trainee, 404, "")
}

func TestManagedResourcesReceiptFailureRollsBackInventoryAndLedger(t *testing.T) {
	f := newAdminUsersFixture(t)
	user := f.seedUser("atomic-resource-owner", false)
	for index, asset := range []string{"sketch_paper", "gacha:permanent", "lake:coins", "whale:pearls", "whale:conch_shards"} {
		body, _ := json.Marshal(rewards.ResourceAdjustment{Asset: asset, Direction: "increase", Quantity: "1", ExpectedQuantity: "0", Reason: "rollback test"})
		key := fmt.Sprintf("atomic-resource-adjust-%04d", index)
		if _, err := f.store.DB().Exec(`CREATE TRIGGER fail_resource_receipt BEFORE UPDATE ON idempotency_records WHEN NEW.state='completed' BEGIN SELECT RAISE(ABORT,'injected receipt failure'); END`); err != nil {
			t.Fatal(err)
		}
		failed := f.request("PATCH", routeUserResources, fmt.Sprintf("/admin/api/users/%d/resources", user), string(body), user, key)
		if failed.Code != 500 {
			t.Fatal(failed.Code, failed.Body)
		}
		items, err := f.service.managedResources(t.Context(), f.adminID, user, roleAdmin)
		if err != nil {
			t.Fatal(err)
		}
		for _, item := range items {
			if item.ID == asset && item.Quantity != "0" {
				t.Fatal("failed transaction changed inventory", item)
			}
		}
		if _, err := f.store.DB().Exec("DROP TRIGGER fail_resource_receipt"); err != nil {
			t.Fatal(err)
		}
		retry := f.request("PATCH", routeUserResources, fmt.Sprintf("/admin/api/users/%d/resources", user), string(body), user, key)
		if retry.Code != 200 {
			t.Fatal("retry after rollback", retry.Code, retry.Body)
		}
	}
}
