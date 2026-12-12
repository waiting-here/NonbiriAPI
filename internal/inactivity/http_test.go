package inactivity

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/waiting-here/NonbiriAPI/internal/auth"
	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/host"
	"github.com/waiting-here/NonbiriAPI/internal/maintenance"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
	"github.com/waiting-here/NonbiriAPI/internal/resources"
	"github.com/waiting-here/NonbiriAPI/internal/useractivity"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

type testProvider struct{}

func (testProvider) AuthorizationURL(context.Context, auth.DiscordAuthorizeRequest) (string, error) {
	return "https://identity.example.invalid", nil
}
func (testProvider) Exchange(context.Context, string, string) (auth.DiscordLogin, error) {
	return auth.DiscordLogin{}, auth.ErrProviderUnauthorized
}

type testMaintenance struct{}

func (testMaintenance) State() (maintenance.State, bool) { return maintenance.State{}, true }

type sessionAuthority struct {
	authority *authz.Authorizer
	last      context.Context
}

func (a *sessionAuthority) AuthorizeAdmin(ctx context.Context, tx *sql.Tx, id int64) error {
	actor, ok := auth.ActorFromContext(ctx)
	if !ok || actor.Kind != authz.ActorAdminSession || actor.UserID != id {
		return authz.ErrUnauthorized
	}
	a.last = ctx
	_, err := a.authority.Authorize(ctx, tx, actor, authz.Requirement{Role: authz.RoleAdministrator})
	return err
}

func TestHTTPFinalSessionAuthorityRevisionAndReplay(t *testing.T) {
	e := fixture(t)
	user := e.user(t, "review", 6, 1000, 1000)
	clock := func() time.Time { return time.Unix(testNow, 0) }
	final := &sessionAuthority{authority: authz.New(authz.Options{Now: clock})}
	e.s.auth = final
	runtime, err := auth.NewRuntime(auth.RuntimeConfig{Store: e.store, Provider: testProvider{}, DiscordClientID: "test", UserSiteBaseURL: "https://example.invalid", AdminUsername: "operator", AdminPassword: "fictional test password", CredentialKeyDeriver: e.vault, Authorizer: final.authority, Maintenance: testMaintenance{}, Now: clock})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = runtime.Close() })
	if err = RegisterAdminRoutes(runtime, e.s); err != nil {
		t.Fatal(err)
	}
	var userContext context.Context
	if err = runtime.RegisterUserRoute("GET", "/api/inactivity-policy/status", func(w http.ResponseWriter, r *http.Request, _ resources.UserPrincipal) {
		userContext = context.WithoutCancel(r.Context())
		e.s.StatusHTTP(w, r)
	}); err != nil {
		t.Fatal(err)
	}
	handler := runtime.AdminHandler()
	login := httptest.NewRequest("POST", "https://admin.example.invalid/admin/api/login", strings.NewReader(`{"username":"operator","password":"fictional test password"}`))
	login.Header.Set("Content-Type", "application/json")
	login = login.WithContext(host.WithStation(login.Context(), host.StationAdmin))
	writer := httptest.NewRecorder()
	handler.ServeHTTP(writer, login)
	var cookie *http.Cookie
	for _, c := range writer.Result().Cookies() {
		if c.Name == auth.AdminSessionCookieName {
			cookie = c
		}
	}
	if writer.Code != 200 || cookie == nil {
		t.Fatal("login", writer.Code, writer.Body.String())
	}
	call := func(method, path, body, key string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "https://admin.example.invalid"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if key != "" {
			r.Header.Set("Idempotency-Key", key)
		}
		r.AddCookie(cookie)
		r = r.WithContext(host.WithStation(r.Context(), host.StationAdmin))
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	got := call("GET", "/admin/api/inactivity-policy", "", "")
	if got.Code != 200 || got.Header().Get("Cache-Control") != "no-store" {
		t.Fatal(got.Code, got.Body.String())
	}
	var initial Configuration
	if err = json.Unmarshal(got.Body.Bytes(), &initial); err != nil {
		t.Fatal(err)
	}
	input := Update{initial.Revision, testPolicy()}
	raw, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	key := "inactivity-policy-save-request-0001"
	first := call("PUT", "/admin/api/inactivity-policy", string(raw), key)
	again := call("PUT", "/admin/api/inactivity-policy", string(raw), key)
	if first.Code != 200 || again.Code != 200 || first.Body.String() != again.Body.String() {
		t.Fatal(first.Code, first.Body.String(), again.Code, again.Body.String())
	}
	if scalar(t, e.store.DB(), `SELECT count(*) FROM inactivity_audits WHERE action='configure'`) != 1 {
		t.Fatal("replay rewrote audit")
	}
	if conflict := call("PUT", "/admin/api/inactivity-policy", string(raw), key+"2"); conflict.Code != 409 {
		t.Fatal("stale revision accepted", conflict.Code)
	}
	var current Configuration
	if err = json.Unmarshal(first.Body.Bytes(), &current); err != nil {
		t.Fatal(err)
	}
	if current.DecayGraceUntil != testNow+graceSeconds {
		t.Fatal("enable grace missing")
	}
	input.ExpectedRevision = current.Revision
	previewRaw, _ := json.Marshal(PreviewInput{Update: input, Limit: 1})
	preview := call("POST", "/admin/api/inactivity-policy/preview", string(previewRaw), "")
	if preview.Code != 200 {
		t.Fatal(preview.Code, preview.Body.String())
	}
	if scalar(t, e.store.DB(), `SELECT count(*) FROM inactivity_runs`) != 0 {
		t.Fatal("preview executed policy")
	}
	for n := range 21 {
		e.user(t, "page-"+strconv.Itoa(n), 1, 1000, 0)
	}
	total := scalar(t, e.store.DB(), `SELECT count(*) FROM user_activity_state`)
	for _, test := range []struct {
		page     string
		size     int
		wantPage string
		wantRows int
	}{
		{"1", 10, "1", 10}, {"2", 10, "2", 10}, {"999", 10, "3", int(total) - 20}, {"1", 50, "1", int(total)},
	} {
		raw, _ := json.Marshal(PreviewInput{Update: input, Page: test.page, Limit: test.size})
		response := call("POST", "/admin/api/inactivity-policy/preview", string(raw), "")
		var result PreviewPage
		if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &result) != nil {
			t.Fatal("numbered preview", response.Code, response.Body.String())
		}
		if result.Pagination == nil || result.Pagination.Page != test.wantPage || result.Pagination.TotalItems != strconv.FormatInt(total, 10) || len(result.Data) != test.wantRows || result.NextCursor != nil {
			t.Fatalf("incorrect preview page %+v", result)
		}
	}
	for _, page := range []PreviewInput{{Update: input, Page: "0", Limit: 10}, {Update: input, Page: "1", Limit: 11}, {Update: input, Page: "1", Cursor: position(user), Limit: 10}} {
		raw, _ := json.Marshal(page)
		if response := call("POST", "/admin/api/inactivity-policy/preview", string(raw), ""); response.Code != 400 {
			t.Fatal("invalid page accepted", response.Code)
		}
	}
	input.Policy.ExecutionTime = "12:00"
	if _, err := e.store.DB().Exec(`DELETE FROM site_config WHERE key='site_timezone_offset_minutes'`); err != nil {
		t.Fatal(err)
	}
	timed, _ := json.Marshal(input)
	if response := call("PUT", "/admin/api/inactivity-policy", string(timed), key+"-clock"); response.Code != 400 {
		t.Fatal("clock accepted without site timezone", response.Code)
	}
	if _, err := e.store.DB().Exec(`INSERT INTO site_config(key,value,updated_at) VALUES('site_timezone_offset_minutes','480',?)`, testNow); err != nil {
		t.Fatal(err)
	}
	scheduledResponse := call("PUT", "/admin/api/inactivity-policy", string(timed), key+"-clock")
	var scheduled Configuration
	if scheduledResponse.Code != 200 || json.Unmarshal(scheduledResponse.Body.Bytes(), &scheduled) != nil || scheduled.ExecutionTime != "12:00" || scheduled.SiteTimezoneOffsetMinutes == nil || *scheduled.SiteTimezoneOffsetMinutes != 480 {
		t.Fatal("clock not persisted", scheduledResponse.Code, scheduledResponse.Body.String())
	}
	if scalar(t, e.store.DB(), `SELECT count(*) FROM site_config WHERE key='site_timezone_offset_locked' AND value='1'`) != 1 {
		t.Fatal("scheduled policy did not pin the site timezone")
	}
	if scalar(t, e.store.DB(), `SELECT count(*) FROM inactivity_runs`) != 0 {
		t.Fatal("configuration or pagination executed policy")
	}
	statsTx, err := e.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err = useractivity.ObserveTx(context.Background(), statsTx, user, testNow, useractivity.Gwent); err != nil {
		_ = statsTx.Rollback()
		t.Fatal(err)
	}
	if err = statsTx.Commit(); err != nil {
		t.Fatal(err)
	}
	api := "/admin/api/activity-stats"
	statsResponse := call("GET", api+"?any=bluewhale,gwent&grain=week", "", "")
	var statistics activityStatistics
	if statsResponse.Code != 200 || statsResponse.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(statsResponse.Body.Bytes(), &statistics) != nil || statistics.Day.Active != 1 || statistics.Cleanup == nil {
		t.Fatal(statsResponse.Code, statsResponse.Body.String())
	}
	for _, field := range []string{`"user_id"`, `"username"`, `"slot"`, `"band"`, `"members"`, `"inactivity-review"`} {
		if strings.Contains(statsResponse.Body.String(), field) {
			t.Fatal("account data returned with totals", field)
		}
	}
	for _, query := range []string{"?any=gwent&any=unknown", "?user_id=1", "?grain=week&grain=month", "?through=2025-02-31", "?from=2000-01-01", "?without=gwent,"} {
		if result := call("GET", api+query, "", ""); result.Code != 400 {
			t.Fatal(query, result.Code, result.Body.String())
		}
	}
	auditPage := call("GET", "/admin/api/inactivity-policy/audits?page_size=1", "", "")
	if auditPage.Code != 200 || !strings.Contains(auditPage.Body.String(), `"next_cursor":"`) {
		t.Fatal("audit page missing", auditPage.Code, auditPage.Body.String())
	}
	for _, bad := range []string{`{"expected_revision":"2","policy":{},"extra":1}`, `{"expected_revision":"2","expected_revision":"2","policy":{}}`} {
		if w := call("PUT", "/admin/api/inactivity-policy", bad, key); w.Code != 400 {
			t.Fatal("invalid body accepted", w.Code)
		}
	}
	if w := call("GET", "/admin/api/inactivity-policy/runs?page_size=101", "", ""); w.Code != 400 {
		t.Fatal("unbounded page accepted")
	}
	checkHistoryPagination(t, e, call)
	ctx := context.WithoutCancel(final.last)
	actor, ok := auth.ActorFromContext(ctx)
	if !ok {
		t.Fatal("actor missing")
	}
	if _, err = e.s.Get(context.Background()); !errors.Is(err, ErrForbidden) {
		t.Fatal("missing admin accepted", err)
	}
	if _, err = e.store.DB().Exec(`UPDATE sessions SET cred_gen='replaced' WHERE token_hash=?`, actor.SessionTokenHash); err != nil {
		t.Fatal(err)
	}
	if _, err = e.s.statistics(ctx, useractivity.Query{}); !errors.Is(err, ErrForbidden) {
		t.Fatal("replaced session could read activity statistics", err)
	}
	if _, err = e.s.Get(ctx); !errors.Is(err, ErrForbidden) {
		t.Fatal("replaced session accepted", err)
	}
	if _, err = e.store.DB().Exec(`UPDATE sessions SET cred_gen=?,user_id=? WHERE token_hash=?`, actor.SessionGeneration, user, actor.SessionTokenHash); err != nil {
		t.Fatal(err)
	}
	if _, err = e.s.Put(ctx, input, key); !errors.Is(err, ErrForbidden) {
		t.Fatal("mismatched admin accepted", err)
	}
	if _, err = e.store.DB().Exec(`DELETE FROM sessions WHERE token_hash=?`, actor.SessionTokenHash); err != nil {
		t.Fatal(err)
	}
	if _, err = e.s.Runs(ctx, 0, 100); !errors.Is(err, ErrForbidden) {
		t.Fatal("revoked admin accepted", err)
	}
	if _, err = e.s.Audits(ctx, 0, 100); !errors.Is(err, ErrForbidden) {
		t.Fatal("revoked admin read policy audit", err)
	}
	if _, err = e.s.RunsNumbered(ctx, pagination.Default()); !errors.Is(err, ErrForbidden) {
		t.Fatal("revoked admin read numbered runs", err)
	}
	if _, err = e.s.AuditsNumbered(ctx, pagination.Default()); !errors.Is(err, ErrForbidden) {
		t.Fatal("revoked admin read numbered audit", err)
	}
	token := strings.Repeat("A", 43)
	hash := sha256.Sum256([]byte(token))
	if _, err = e.store.DB().Exec(`INSERT INTO sessions(token_hash,user_id,last_seen_at,expires_at,absolute_expires_at,created_at,cred_gen) VALUES(?,?,?,?,?,?,?)`, hex.EncodeToString(hash[:]), user, testNow, testNow+600, testNow+1200, testNow, "test-generation"); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest("GET", "https://example.invalid/api/inactivity-policy/status", nil)
	request.AddCookie(&http.Cookie{Name: auth.UserSessionCookieName, Value: token})
	request = request.WithContext(host.WithStation(request.Context(), host.StationUser))
	response := httptest.NewRecorder()
	runtime.UserHandler().ServeHTTP(response, request)
	if response.Code != 200 || !strings.Contains(response.Body.String(), `"exempt_reason":"steward"`) {
		t.Fatal(response.Code, response.Body.String())
	}
	if _, err = e.s.statistics(userContext, useractivity.Query{}); !errors.Is(err, ErrForbidden) {
		t.Fatal("steward could read activity statistics", err)
	}
	if _, err = e.s.Get(userContext); !errors.Is(err, ErrForbidden) {
		t.Fatal("level 6 edited policy", err)
	}
	if scalar(t, e.store.DB(), `SELECT activity_seq FROM user_activity_state WHERE user_id=?`, user) != 0 {
		t.Fatal("read refreshed activity")
	}
}
