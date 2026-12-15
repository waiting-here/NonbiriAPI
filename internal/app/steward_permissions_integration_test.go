package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
)

func TestStewardRouteRetirementPreservesSavedPolicyAcrossRoleChanges(t *testing.T) {
	f := newGameWireFixture(t)
	setLevel := func(level int) {
		t.Helper()
		if _, err := f.store.DB().Exec("UPDATE users SET level=? WHERE id=?", level, f.userID); err != nil {
			t.Fatal(err)
		}
	}
	old := authz.DefaultStewardPermissions(5)
	old.Permissions["egress.read"] = true
	old.Permissions["charity.backoff"] = true
	old.Permissions["users.profile"] = true
	old.Limits["users.rpm_limit_max"] = "67"
	grants, _ := json.Marshal(old.Permissions)
	limits, _ := json.Marshal(old.Limits)
	if _, err := f.store.DB().Exec(`INSERT INTO steward_permissions(user_id,revision,permissions,limits,donation_scope,created_at,updated_at)
		VALUES(?,4,?,?,'enhanced',?,?)`, f.userID, string(grants), string(limits), f.now, f.now); err != nil {
		t.Fatal(err)
	}
	for _, level := range []int{5, 6, 5} {
		setLevel(level)
		session := testApplicationRequest(t, f.app.handler, "GET", auditUserHost, "/api/session", "", f.cookies, nil)
		if session.Code != http.StatusOK || strings.Contains(session.Body.String(), "egress.read") || !strings.Contains(session.Body.String(), `"charity.backoff":true`) {
			t.Fatalf("level %d did not receive the active catalog, HTTP %d", level, session.Code)
		}
		if level == 5 && (!strings.Contains(session.Body.String(), `"users.rpm_limit_max":"67"`) || !strings.Contains(session.Body.String(), `"donation_scope":"enhanced"`)) {
			t.Fatal("the level 5 policy lost its custom limits or scope")
		}
		for path, want := range map[string]int{
			"/api/steward/egress/cloudflare-routes": http.StatusNotFound,
			"/api/steward/endpoint-backoff-options": http.StatusOK,
		} {
			if r := testApplicationRequest(t, f.app.handler, "GET", auditUserHost, path, "", f.cookies, nil); r.Code != want {
				t.Fatalf("level %d %s: HTTP %d, want %d", level, path, r.Code, want)
			}
		}
	}
	readStored := func() string {
		t.Helper()
		var raw string
		if err := f.store.DB().QueryRow("SELECT permissions FROM steward_permissions WHERE user_id=?", f.userID).Scan(&raw); err != nil {
			t.Fatal(err)
		}
		return raw
	}
	path := fmt.Sprintf("/admin/api/users/%d/steward-permissions", f.userID)
	read := func() authz.StewardPermissions {
		t.Helper()
		r := testApplicationRequest(t, f.app.handler, "GET", auditAdminHost, path, "", f.adminCookies, nil)
		var p authz.StewardPermissions
		if r.Code != http.StatusOK || json.Unmarshal(r.Body.Bytes(), &p) != nil || strings.Contains(r.Body.String(), "egress.read") {
			t.Fatal("unexpected permission editor response", r.Code)
		}
		return p
	}
	write := func(p authz.StewardPermissions, key string, want int) {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"expected_revision": p.Revision, "permissions": p.Permissions, "limits": p.Limits, "donation_scope": p.DonationScope})
		r := testApplicationRequest(t, f.app.handler, "PUT", auditAdminHost, path, string(body), f.adminCookies, map[string]string{
			"Content-Type": "application/json", "Origin": "http://" + auditAdminHost, "Idempotency-Key": "steward-revision-" + key,
		})
		if r.Code != want || strings.Contains(r.Body.String(), "egress.read") {
			t.Fatalf("policy replacement HTTP %d, want %d", r.Code, want)
		}
	}
	first, stale := read(), read()
	if readStored() != string(grants) || first.Revision != "4" || !first.Permissions["users.profile"] {
		t.Fatal("reading a saved policy rewrote it or lost a grant")
	}
	old.Revision, old.DonationScope = first.Revision, first.DonationScope
	write(old, "retired", http.StatusBadRequest)
	first.Permissions["users.profile"] = false
	write(first, "current", http.StatusOK)
	write(first, "current", http.StatusOK)
	write(stale, "stale", http.StatusConflict)
	saved := read()
	if saved.Revision != "5" || !saved.Permissions["charity.backoff"] || saved.Permissions["users.profile"] || saved.Limits["users.rpm_limit_max"] != "67" || saved.DonationScope != authz.DonationScopeEnhanced {
		t.Fatal("unexpected saved policy after replacement and stale edit")
	}
	if !strings.Contains(readStored(), `"egress.read":false`) {
		t.Fatal("schema 64 storage slot should be inert after an explicit edit")
	}
}

func TestPerUserStewardPermissionsRealSessionFullAndNone(t *testing.T) {
	f := newGameWireFixture(t)
	if _, err := f.store.DB().Exec(`UPDATE users SET level=5 WHERE id=?`, f.userID); err != nil {
		t.Fatal(err)
	}
	p := authz.DefaultStewardPermissions(6)
	put := func(revision, key string) {
		t.Helper()
		raw, _ := json.Marshal(map[string]any{"expected_revision": revision, "permissions": p.Permissions, "limits": p.Limits, "donation_scope": p.DonationScope})
		got := testApplicationRequest(t, f.app.handler, "PUT", auditAdminHost, fmt.Sprintf("/admin/api/users/%d/steward-permissions", f.userID), string(raw), f.adminCookies, map[string]string{"Content-Type": "application/json", "Origin": "http://" + auditAdminHost, "Idempotency-Key": "steward-policy-" + strings.Repeat(key, 22)})
		if got.Code != 200 {
			t.Fatalf("put permissions: %d %s", got.Code, got.Body)
		}
	}
	paths := []string{"/api/steward/overview/endpoints?page=1&page_size=10", "/api/steward/overview/endpoints/users?base_url=https%3A%2F%2Fexample.test&page=1&page_size=10", "/api/steward/endpoint-backoff-options", "/api/steward/endpoint-backoff-policies?page=1&page_size=10", "/api/steward/time-context", "/api/steward/users?page=1&page_size=10", "/api/steward/blacklist?page=1&page_size=10", "/api/steward/charity-models?page=1&page_size=10", "/api/steward/charity-binding-presets?page=1&page_size=10", "/api/steward/charity-price-templates?page=1&page_size=10", "/api/steward/logs?page=1&page_size=10", "/api/steward/logs/pressure", "/api/steward/abuse-audit/client-rules", "/api/steward/maintenance"}
	for _, path := range paths[:4] {
		got := testApplicationRequest(t, f.app.handler, http.MethodGet, auditUserHost, path, "", f.cookies, nil)
		if got.Code != 403 || !strings.Contains(got.Body.String(), "steward_permission_denied") {
			t.Fatalf("default5 endpoint denial %s: %d %s", path, got.Code, got.Body)
		}
	}
	put("0", "P")
	for _, path := range paths {
		got := testApplicationRequest(t, f.app.handler, http.MethodGet, auditUserHost, path, "", f.cookies, nil)
		if got.Code != 200 {
			t.Fatalf("full5 %s: %d %s", path, got.Code, got.Body)
		}
	}
	p.DonationScope = authz.DonationScopeNone
	for key := range p.Permissions {
		p.Permissions[key] = false
	}
	put("1", "Q")
	for _, path := range paths {
		got := testApplicationRequest(t, f.app.handler, http.MethodGet, auditUserHost, path, "", f.cookies, nil)
		if got.Code != 403 || !strings.Contains(got.Body.String(), "steward_permission_denied") {
			t.Fatalf("none5 %s: %d %s", path, got.Code, got.Body)
		}
	}
	got := testApplicationRequest(t, f.app.handler, http.MethodGet, auditUserHost, "/api/session", "", f.cookies, nil)
	if got.Code != 200 || !strings.Contains(got.Body.String(), `"effective_level":5`) || !strings.Contains(got.Body.String(), `"steward_permissions"`) {
		t.Fatalf("personal session changed: %d %s", got.Code, got.Body)
	}
	if _, err := f.store.DB().Exec(`UPDATE users SET level=6 WHERE id=?`, f.userID); err != nil {
		t.Fatal(err)
	}
	for _, path := range paths {
		got = testApplicationRequest(t, f.app.handler, http.MethodGet, auditUserHost, path, "", f.cookies, nil)
		if got.Code != 200 {
			t.Fatalf("level6 lost authority %s: %d %s", path, got.Code, got.Body)
		}
	}
	if _, err := f.store.DB().Exec(`UPDATE users SET level=1 WHERE id=?`, f.userID); err != nil {
		t.Fatal(err)
	}
	for _, path := range paths[:4] {
		got = testApplicationRequest(t, f.app.handler, http.MethodGet, auditUserHost, path, "", f.cookies, nil)
		if got.Code != 403 {
			t.Fatalf("ordinary endpoint access %s: %d %s", path, got.Code, got.Body)
		}
	}
}
