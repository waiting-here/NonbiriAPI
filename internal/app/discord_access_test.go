package app

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/discordgate"
)

func TestDiscordAccessAcrossSessionsAndCallerKeys(t *testing.T) {
	f := newGameWireFixture(t)
	ctx := t.Context()
	const path = "/admin/api/discord-access"
	get := func(host, path string, cookies []*http.Cookie, headers map[string]string, code int, contains string) {
		t.Helper()
		res := testApplicationRequest(t, f.app.handler, "GET", host, path, "", cookies, headers)
		if res.Code != code || !strings.Contains(res.Body.String(), contains) {
			t.Fatalf("%s got %d: %.360s", path, res.Code, res.Body.String())
		}
	}
	get(auditAdminHost, path, f.cookies, nil, 401, "")
	get(auditAdminHost, path+"?guild_id=1", f.adminCookies, nil, 200, `"lookup_error":true`)
	authHeader := map[string]string{"Authorization": "Bearer " + f.callerKey}
	get(auditUserHost, "/v1/models", nil, authHeader, 200, `"object":"list"`)
	configure := func(mode, key string) string {
		t.Helper()
		p, _ := discordgate.Parse(discordgate.Single("1", "9"))
		p.Guilds[0].Mode = "query"
		p.Enforcement = mode
		raw, _ := json.Marshal(p)
		body, _ := json.Marshal(map[string]string{"value": string(raw)})
		headers := map[string]string{"Content-Type": "application/json", "Origin": "http://" + auditAdminHost, "Idempotency-Key": strings.Repeat(key, 22)}
		res := testApplicationRequest(t, f.app.handler, "PATCH", auditAdminHost, "/admin/api/site-config/discord_access_rules", string(body), f.adminCookies, headers)
		if res.Code != 200 {
			t.Fatalf("setting %s: %d %s", mode, res.Code, res.Body.String())
		}
		return string(raw)
	}
	raw := configure("observe", "x")
	now := time.Now()
	record := func(present bool) {
		now = now.Add(time.Second)
		f.app.discordAccess.Record(ctx, f.userID, "root-caller", raw, map[string]discordgate.Member{"1": {Present: present, Roles: []string{"9"}}}, now)
	}
	record(false)
	get(auditAdminHost, path, f.adminCookies, nil, 200, `"denied":1`)
	get(auditUserHost, "/api/games", f.cookies, nil, 200, "")
	get(auditUserHost, "/v1/models", nil, authHeader, 200, "")
	raw = configure("enforce", "y")
	get(auditUserHost, "/api/session", f.cookies, nil, 200, `"discord_access":"frozen"`)
	get(auditUserHost, "/api/games", f.cookies, nil, 403, "discord_access_frozen")
	get(auditUserHost, "/v1/models", nil, authHeader, 403, "discord_access_frozen")
	get(auditUserHost, "/api/auth/mfa", f.cookies, nil, 200, "")
	record(true)
	get(auditUserHost, "/api/games", f.cookies, nil, 200, "")
	get(auditUserHost, "/v1/models", nil, authHeader, 200, "")
}
