package auth

import (
	"net/http"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/host"
)

func countSessionCookies(response *http.Response, name string) int {
	var count int
	for _, cookie := range response.Cookies() {
		if cookie.Name == name {
			count++
		}
	}
	return count
}

func TestBrowserSessionCookieOnlyWhenExpiryChanges(t *testing.T) {
	f := newRuntimeFixture(t, func(c *RuntimeConfig) { c.SessionIdleTTL = 2 * time.Minute; c.SessionAbsoluteTTL = 3 * time.Minute })
	if err := f.runtime.RegisterOptionalUserRoute(http.MethodGet, "/api/optional-read", func(w http.ResponseWriter, _ *http.Request, _ *OptionalUserPrincipal) { w.WriteHeader(http.StatusOK) }); err != nil {
		t.Fatal(err)
	}
	user := loginUser(t, f, "session-cookie", "")
	login := request(t, f.runtime.AdminHandler(), host.StationAdmin, http.MethodPost, "https://admin.example/admin/api/login", `{"username":"operator","password":"correct horse battery staple"}`, nil, map[string]string{"Content-Type": "application/json", "Sec-Fetch-Site": "same-origin"})
	admin := responseCookie(t, login, AdminSessionCookieName)
	browser := map[string]string{"Sec-Fetch-Site": "same-origin"}
	check := func(cookie *http.Cookie, path string, headers map[string]string, expiry int64) {
		t.Helper()
		handler, station, origin := f.runtime.UserHandler(), host.StationUser, "https://user.example"
		if cookie == admin {
			handler, station, origin = f.runtime.AdminHandler(), host.StationAdmin, "https://admin.example"
		}
		r := request(t, handler, station, http.MethodGet, origin+path, "", []*http.Cookie{cookie}, headers)
		if r.Code != http.StatusOK {
			t.Fatalf("%s: HTTP %d", path, r.Code)
		}
		if expiry == 0 {
			if countSessionCookies(r.Result(), cookie.Name) > 0 {
				t.Errorf("%s: repeated the original cookie", path)
			}
			return
		}
		got := responseCookie(t, r, cookie.Name)
		if got.Value != cookie.Value || got.Expires.Unix() != authTestNow+expiry || !got.HttpOnly || !got.Secure || got.Path != cookie.Path || got.SameSite != http.SameSiteLaxMode {
			t.Errorf("%s: unexpected renewed session", path)
		}
	}
	check(user, "/api/session", browser, 0)
	check(user, "/api/optional-read", browser, 0)
	check(admin, "/admin/api/session", browser, 0)
	check(user, "/api/session", nil, 120)
	station := map[string]string{"X-Session-Renewal": "on-change"}
	check(user, "/api/session", station, 0)
	check(admin, "/admin/api/session", station, 0)
	check(admin, "/admin/api/session", nil, 120)
	f.clock.Add(29 * time.Second)
	check(user, "/api/me", browser, 0)
	f.clock.Add(time.Second)
	check(user, "/api/optional-read", browser, 150)
	check(user, "/api/session", browser, 0)
	check(admin, "/admin/api/session", browser, 150)
	check(admin, "/admin/api/session", browser, 0)
	f.clock.Add(time.Minute)
	check(user, "/api/session", browser, 180)
	check(admin, "/admin/api/session", browser, 180)
	f.clock.Add(30 * time.Second)
	check(user, "/api/session", browser, 0)
	check(admin, "/admin/api/session", browser, 0)
}

func TestConcurrentBrowserReadsOnlyIssueOneRenewal(t *testing.T) {
	f := newRuntimeFixture(t, func(c *RuntimeConfig) { c.SessionIdleTTL = 12 * time.Second })
	cookie := loginUser(t, f, "renew-once", "")
	f.clock.Add(6 * time.Second)
	handler := f.runtime.UserHandler()
	start := make(chan struct{})
	results := make(chan int, 6)
	for range cap(results) {
		go func() {
			<-start
			r := request(t, handler, host.StationUser, http.MethodGet, "https://user.example/api/session", "", []*http.Cookie{cookie}, map[string]string{"Sec-Fetch-Site": "same-origin"})
			if r.Code != http.StatusOK {
				results <- -1
				return
			}
			results <- countSessionCookies(r.Result(), cookie.Name)
		}()
	}
	close(start)
	total := 0
	for range cap(results) {
		n := <-results
		if n < 0 {
			t.Error("session read failed")
		}
		total += n
	}
	if total != 1 {
		t.Errorf("got %d renewals for one new expiry", total)
	}
}
