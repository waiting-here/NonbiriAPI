package auth

import (
	"context"
	"encoding/base32"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/discordgate"
	"github.com/waiting-here/NonbiriAPI/internal/host"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
	"github.com/waiting-here/NonbiriAPI/internal/totp"
)

func setDiscordRules(t *testing.T, f *runtimeFixture, raw string) {
	t.Helper()
	if _, err := f.store.DB().Exec("UPDATE site_config SET value=? WHERE key=?", raw, discordgate.ConfigKey); err != nil {
		t.Fatal(err)
	}
}

func TestOAuthMultipleGuildsOneLookupPerReferencedServer(t *testing.T) {
	const rules = `{
        "guilds":[{"id":"slow"},{"id":"other","roles":[{"id":"subscriber"},{"id":"blocked"}]},{"id":"unused"}],
        "rule":{"op":"any","children":[
            {"op":"member","guild_id":"slow"},
            {"op":"all","children":[
                {"op":"role","guild_id":"other","role_id":"subscriber"},
                {"op":"role","guild_id":"other","role_id":"blocked","negate":true}
            ]}
        ]}
    }`
	expected := rules
	var calls atomic.Int32
	var observed map[string]discordgate.Member
	var recordedUser int64
	f := newRuntimeFixture(t, func(c *RuntimeConfig) {
		c.OnDiscordVerified = func(_ context.Context, userID int64, id, raw string, facts map[string]discordgate.Member, started time.Time) {
			if started.IsZero() || userID <= 0 || id != "new" || raw != expected || recordedUser != 0 && recordedUser != userID {
				t.Fatal("wrong proof context")
			}
			observed, recordedUser = facts, userID
		}
	})
	setDiscordRules(t, f, rules)
	login := DiscordLogin{Identity: DiscordIdentity{ID: "new", Username: "Member"}, GuildMember: func(_ context.Context, id string) (GuildMember, error) {
		calls.Add(1)
		switch id {
		case "slow":
			return GuildMember{}, ErrProviderUnavailable
		case "other":
			return GuildMember{Nick: "Other Nick", Avatar: "profile", Roles: []string{"subscriber", "private"}}, nil
		default:
			t.Errorf("queried unrelated server %s", id)
			return GuildMember{}, nil
		}
	}}
	res := discordGateCallback(t, f, login)
	if res.Code != http.StatusFound || calls.Load() != 2 {
		t.Fatalf("registration: %d %s calls=%d", res.Code, res.Body, calls.Load())
	}
	if len(observed) != 1 || !observed["other"].Present || len(observed["other"].Roles) != 1 || observed["other"].Roles[0] != "subscriber" {
		t.Fatal(observed)
	}
	var nick, avatar string
	if err := f.store.DB().QueryRow("SELECT guild_nick,guild_avatar_url FROM users WHERE discord_id='new' AND id=?", recordedUser).Scan(&nick, &avatar); err != nil || nick != "Other Nick" || !strings.Contains(avatar, "/guilds/other/users/new/") {
		t.Fatal(nick, avatar, err)
	}

	// The second server alone no longer satisfies this all-group.
	expected = strings.Replace(rules, `"op":"any"`, `"op":"all"`, 1)
	setDiscordRules(t, f, expected)
	if res := discordGateCallback(t, f, login); res.Code != http.StatusServiceUnavailable {
		t.Fatal(res.Code, res.Body)
	}
}

func TestRestrictedAccountCanRecoverWithoutReopeningBusinessAccess(t *testing.T) {
	status := ""
	f := newRuntimeFixture(t, func(c *RuntimeConfig) {
		c.DiscordAccess = func(context.Context, int64) string { return status }
	})
	if err := f.runtime.RegisterOptionalUserRoute("GET", "/api/optional", func(w http.ResponseWriter, _ *http.Request, _ *OptionalUserPrincipal) { w.WriteHeader(204) }); err != nil {
		t.Fatal(err)
	}
	if err := f.runtime.RegisterContinuationUserRoute("GET", "/api/live", func(w http.ResponseWriter, _ *http.Request, _ resources.ContinuationUserPrincipal) {
		w.WriteHeader(204)
	}); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/api/account/export", "/api/account/delete"} {
		if err := f.runtime.RegisterUserRoute("POST", path, func(w http.ResponseWriter, _ *http.Request, _ resources.UserPrincipal) { w.WriteHeader(204) }); err != nil {
			t.Fatal(err)
		}
	}
	loginUser(t, f, "before-removal", "")
	rules := `{"guilds":[{"id":"g","mode":"events"}],"rule":{"op":"member","guild_id":"g"},"enforcement":"enforce"}`
	setDiscordRules(t, f, rules)
	login := DiscordLogin{Identity: DiscordIdentity{ID: "discord-1", Username: "Existing"}, GuildMember: func(context.Context, string) (GuildMember, error) { return GuildMember{}, nil }}
	if got := discordGateCallback(t, f, login); got.Code != 401 {
		t.Fatal("potentially unrestricted session returned", got.Code)
	}
	status = "frozen"
	callback := discordGateCallback(t, f, login)
	if callback.Code != http.StatusFound {
		t.Fatal(callback.Code, callback.Body)
	}
	cookie := responseCookie(t, callback, UserSessionCookieName)
	userID, actor := userSessionIdentity(t, f, cookie)

	for _, path := range []string{"/api/session", "/api/me"} {
		got := mfaRequest(t, f, cookie, "GET", path, "")
		var envelope UserEnvelope
		if got.Code != 200 || json.Unmarshal(got.Body.Bytes(), &envelope) != nil || envelope.User.DiscordAccess != "frozen" {
			t.Fatal("cannot see reason", got.Code, got.Body)
		}
	}
	for _, path := range []string{"/api/account/export", "/api/account/delete"} {
		if got := mfaRequest(t, f, cookie, "POST", path, ""); got.Code != 204 {
			t.Fatal("recovery blocked", path, got.Code, got.Body)
		}
	}
	for _, route := range []string{"GET /api/optional", "GET /api/live", "PATCH /api/me", "GET /api/me/usage", "POST /api/auth/mfa/disable"} {
		method, path, _ := strings.Cut(route, " ")
		got := mfaRequest(t, f, cookie, method, path, "")
		if got.Code != 403 || !strings.Contains(got.Body.String(), "discord_access_frozen") {
			t.Fatal("restricted path", route, got.Code, got.Body)
		}
	}
	if _, err := f.runtime.VerifyUserSessionMFA(t.Context(), userID, actor.SessionTokenHash); !errors.Is(err, authz.ErrForbidden) {
		t.Fatal("live stream survived", err)
	}
	if got := request(t, f.runtime.UserHandler(), host.StationUser, "GET", "https://user.example/api/optional", "", nil, nil); got.Code != 204 {
		t.Fatal("anonymous access changed", got.Code)
	}
	login.Identity.ID = "new"
	if res := discordGateCallback(t, f, login); res.Code != 401 {
		t.Fatal("unqualified registration", res.Code)
	}
	status = "unavailable"
	if got := mfaRequest(t, f, cookie, "GET", "/api/live", ""); got.Code != 503 || !strings.Contains(got.Body.String(), "discord_access_unavailable") {
		t.Fatal("missing temporary failure", got.Code, got.Body)
	}
	status = ""
	if got := mfaRequest(t, f, cookie, "GET", "/api/live", ""); got.Code != 204 {
		t.Fatal("access did not resume", got.Code, got.Body)
	}
}

func TestRecoveryRechecksBanAndCurrentMode(t *testing.T) {
	var beforeAdmission func()
	f := newRuntimeFixture(t, func(c *RuntimeConfig) {
		c.DiscordAccess = func(context.Context, int64) string {
			if beforeAdmission != nil {
				beforeAdmission()
			}
			return "unavailable"
		}
	})
	addLogin(f.provider, "registered", "123456789012345678")
	loginUser(t, f, "registered", "")
	rules := `{"guilds":[{"id":"g","mode":"query"}],"rule":{"op":"member","guild_id":"g"},"enforcement":"enforce"}`
	login := DiscordLogin{Identity: DiscordIdentity{ID: "123456789012345678", Username: "Existing"}, GuildMember: func(context.Context, string) (GuildMember, error) { return GuildMember{}, ErrProviderUnavailable }}
	for _, policy := range []string{strings.Replace(rules, "query", "login", 1), strings.Replace(rules, "enforce\"", "observe\"", 1)} {
		setDiscordRules(t, f, policy)
		if got := discordGateCallback(t, f, login); got.Code != 503 {
			t.Fatal("issued session under inactive enforcement", got.Code)
		}
	}
	setDiscordRules(t, f, rules)
	if got := discordGateCallback(t, f, login); got.Code != 302 || got.Header().Get("Location") != "/" {
		t.Fatal("restricted recovery failed", got.Code, got.Body)
	}
	beforeAdmission = func() {
		if _, err := f.store.DB().Exec("UPDATE users SET is_banned=1 WHERE discord_id='123456789012345678'"); err != nil {
			t.Fatal(err)
		}
	}
	if got := discordGateCallback(t, f, login); got.Header().Get("Location") != "/access-denied" {
		t.Fatal("ban bypassed", got.Code, got.Header().Get("Location"))
	}
}

func TestMixedDiscordRecoveryPreservesMFAAndPersonalExemptions(t *testing.T) {
	const rules = `{
 "guilds":[{"id":"oauth"},{"id":"chat","mode":"query","roles":[{"id":"member"}]}],
 "rule":{"op":"all","children":[{"op":"member","guild_id":"oauth"},{"op":"role","guild_id":"chat","role_id":"member"}]},
 "enforcement":"enforce"}`
	var account int64
	var facts map[string]discordgate.Member
	status := ""
	f := newRuntimeFixture(t, func(c *RuntimeConfig) {
		c.OnDiscordVerified = func(_ context.Context, id int64, discordID, raw string, members map[string]discordgate.Member, _ time.Time) {
			if raw != rules {
				return
			}
			if id != account || discordID != "discord-1" {
				t.Fatal("proof attached to a different account")
			}
			facts = members
		}
		c.DiscordAccess = func(context.Context, int64) string { return status }
	})
	first := loginUser(t, f, "first", "")
	account, _ = userSessionIdentity(t, f, first)
	if _, err := f.store.DB().Exec("UPDATE site_config SET value='1' WHERE key LIKE 'mfa_required_level_%'"); err != nil {
		t.Fatal(err)
	}
	setDiscordRules(t, f, rules)
	login := DiscordLogin{Identity: DiscordIdentity{ID: "discord-1", Username: "Existing"}, GuildMember: func(_ context.Context, id string) (GuildMember, error) {
		if id == "oauth" {
			return GuildMember{Roles: []string{}}, nil
		}
		return GuildMember{Roles: []string{"other"}}, nil
	}}
	if got := discordGateCallback(t, f, login); got.Code != 401 {
		t.Fatal("unrestricted recovery", got.Code)
	}
	if len(facts) != 2 || !facts["oauth"].Present || !facts["chat"].Present || len(facts["chat"].Roles) != 0 {
		t.Fatal("denial did not record complete, filtered facts", facts)
	}
	status = "frozen"
	callback := discordGateCallback(t, f, login)
	if callback.Code != 302 {
		t.Fatal("limited login", callback.Code)
	}
	cookie := responseCookie(t, callback, UserSessionCookieName)
	if got := mfaRequest(t, f, cookie, "GET", "/api/session", ""); got.Code != 403 || !strings.Contains(got.Body.String(), "mfa_required") {
		t.Fatal("MFA bypass", got.Code)
	}
	setupResponse := mfaRequest(t, f, cookie, "POST", "/api/auth/mfa/setup", "{}")
	var setup mfaSetup
	if setupResponse.Code != 200 || json.Unmarshal(setupResponse.Body.Bytes(), &setup) != nil {
		t.Fatal("MFA enrollment blocked", setupResponse.Code)
	}
	seed, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(setup.Secret)
	if err != nil {
		t.Fatal(err)
	}
	defer clear(seed)
	confirm := func(action string) {
		t.Helper()
		payload := `{"code":"` + totp.Code(seed, f.clock.Now().Unix()/30) + `"}`
		if got := mfaRequest(t, f, cookie, "POST", "/api/auth/mfa/"+action, payload); got.Code != 200 {
			t.Fatal("MFA failed", action, got.Code)
		}
	}
	confirm("confirm")
	if got := mfaRequest(t, f, cookie, "GET", "/api/session", ""); got.Code != 200 || !strings.Contains(got.Body.String(), `"discord_access":"frozen"`) {
		t.Fatal("invalid recovery session", got.Code)
	}
	if got := mfaRequest(t, f, cookie, "GET", "/api/me/usage", ""); got.Code != 403 {
		t.Fatal("proof of identity bypassed the Discord requirement", got.Code)
	}
	// A personal exemption allows ordinary login, but each new session still
	// needs its own MFA proof. An unavailable guild must not prevent recovery.
	f.clock.Add(30 * time.Second)
	setDiscordGate(t, f, "0", "exempt")
	status = ""
	login.GuildMember = func(context.Context, string) (GuildMember, error) { return GuildMember{}, ErrProviderUnavailable }
	callback = discordGateCallback(t, f, login)
	if callback.Code != 302 {
		t.Fatal("exempt login", callback.Code)
	}
	cookie = responseCookie(t, callback, UserSessionCookieName)
	if got := mfaRequest(t, f, cookie, "GET", "/api/me", ""); got.Code != 403 || !strings.Contains(got.Body.String(), "mfa_required") {
		t.Fatal("new session inherited previous proof", got.Code)
	}
	confirm("verify")
	if got := mfaRequest(t, f, cookie, "GET", "/api/me/usage", ""); got.Code != 200 {
		t.Fatal("personal exemption ignored", got.Code)
	}
}
