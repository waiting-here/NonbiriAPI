package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/discordgate"
	"github.com/waiting-here/NonbiriAPI/internal/elevation"
	"github.com/waiting-here/NonbiriAPI/internal/lifecycle"
)

// Check the projections before any new user request has a chance to refresh
// membership. A sign-in between saving the rule and reading it hid stale data.
func TestDiscordRuleEditsApplyBeforeNextAccess(t *testing.T) {
	f := newGameWireFixture(t)
	ctx := t.Context()
	const path = "/admin/api/site-config"
	save := func(rule, key string, batch bool) {
		t.Helper()
		endpoint := path + "/" + discordgate.ConfigKey
		body := map[string]any{"value": rule}
		if batch {
			var revision string
			if err := f.store.DB().QueryRow("SELECT revision FROM config_revisions WHERE domain='site'").Scan(&revision); err != nil {
				t.Fatal(err)
			}
			endpoint = path
			body = map[string]any{"expected_revision": revision, "values": map[string]string{discordgate.ConfigKey: rule}}
		}
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		headers := map[string]string{"Content-Type": "application/json", "Origin": "http://" + auditAdminHost, "Idempotency-Key": strings.Repeat(key, 22)}
		res := testApplicationRequest(t, f.app.handler, "PATCH", auditAdminHost, endpoint, string(b), f.adminCookies, headers)
		if res.Code != 200 {
			t.Fatalf("save rule: %d %s", res.Code, res.Body.String())
		}
	}
	check := func(allowed, denied int, frozen bool) {
		t.Helper()
		r, err := f.app.discordAccess.Status(ctx, "")
		if err != nil || r.Allowed != allowed || r.Denied != denied || r.Unknown != 0 {
			t.Fatalf("membership totals = %+v, err=%v", r, err)
		}
		var held bool
		if err = f.store.DB().QueryRow("SELECT EXISTS(SELECT 1 FROM discord_frozen_users WHERE user_id=?)", f.userID).Scan(&held); err != nil || held != frozen {
			t.Fatalf("background suspension = %t, want %t: %v", held, frozen, err)
		}
	}
	const guilds = `{"guilds":[{"id":"1","mode":"login","roles":[{"id":"9"},{"id":"8"}]},{"id":"2","mode":"query"},{"id":"3","mode":"query"}],"enforcement":"enforce","rule":`
	const reader = `{"op":"role","guild_id":"1","role_id":"9"}`
	const both = `{"op":"all","children":[` + reader + `,{"op":"role","guild_id":"1","role_id":"8"}]}`
	const member = `{"op":"member","guild_id":"2"}`
	original := guilds + `{"op":"all","children":[` + both + `,` + member + `,{"op":"member","guild_id":"3"}]}}`
	save(original, "u", false)
	if err := f.store.DB().QueryRow("SELECT value FROM site_config WHERE key=?", discordgate.ConfigKey).Scan(&original); err != nil {
		t.Fatal(err)
	}
	when := time.Now().Add(-time.Minute)
	f.app.discordAccess.Record(ctx, f.userID, "root-caller", original, map[string]discordgate.Member{
		"1": {Present: true, Roles: []string{"8", "9"}},
		"2": {Present: true}, "3": {},
	}, when)
	check(0, 1, true)

	// The catalog still includes server 3 and role 8 after removing both conditions.
	save(guilds+`{"op":"all","children":[`+both+`,`+member+`]}}`, "v", true)
	check(1, 0, false)
	save(guilds+`{"op":"all","children":[`+reader+`,`+member+`]}}`, "w", false)
	check(1, 0, false)

	hash := sha256.Sum256([]byte(f.cookies[0].Value))
	token, _, err := f.app.authRuntime.ElevationManager().IssueBound(f.userID, elevation.KindUser, hex.EncodeToString(hash[:]))
	if err != nil {
		t.Fatal(err)
	}
	res := testApplicationRequest(t, f.app.handler, "POST", auditUserHost, "/api/account/export", "", f.cookies,
		map[string]string{"Origin": "http://" + auditUserHost, "X-Elevated-Token": token})
	var doc lifecycle.ExportDocument
	if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &doc) != nil {
		t.Fatalf("account export: HTTP %d", res.Code)
	}
	got := doc.User.DiscordAccess
	if got == nil || got.Status != "allow" || got.CheckedAt != when.Unix() || len(got.Guilds) != 2 ||
		got.Guilds[0].GuildID != "1" || !slices.Equal(got.Guilds[0].Roles, []string{"9"}) || got.Guilds[1].GuildID != "2" {
		t.Fatalf("membership after narrowing the rule: %+v", got)
	}
	req := testApplicationRequest(t, f.app.handler, "GET", auditUserHost, "/v1/models", "", nil, map[string]string{"Authorization": "Bearer " + f.callerKey})
	if req.Code != 200 {
		t.Fatalf("existing key returned %d", req.Code)
	}
	save(guilds+reader+"}", "z", true)
	check(0, 0, false)
	var n int
	if err := f.store.DB().QueryRow("SELECT count(*) FROM discord_access_checks").Scan(&n); err != nil || n != 0 {
		t.Fatalf("retained checks in sign-in-only mode: %d, err=%v", n, err)
	}
}
