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

func TestBrowserSessionCookieIssuedOnlyAtLogin(t *testing.T) {
	f := newRuntimeFixture(t, func(c *RuntimeConfig) { c.SessionIdleTTL = 2 * time.Minute; c.SessionAbsoluteTTL = 3 * time.Minute })
	if err := f.runtime.RegisterOptionalUserRoute(http.MethodGet, "/api/optional-read", func(w http.ResponseWriter, _ *http.Request, _ *OptionalUserPrincipal) { w.WriteHeader(http.StatusOK) }); err != nil {
		t.Fatal(err)
	}
	user := loginUser(t, f, "session-cookie", "")
	login := request(t, f.runtime.AdminHandler(), host.StationAdmin, http.MethodPost, "https://admin.example/admin/api/login", `{"username":"operator","password":"correct horse battery staple"}`, nil, map[string]string{"Content-Type": "application/json", "Sec-Fetch-Site": "same-origin"})
	admin := responseCookie(t, login, AdminSessionCookieName)
	for _, cookie := range []*http.Cookie{user, admin} {
		if cookie.MaxAge != 180 || cookie.Expires.Unix() != authTestNow+180 || !cookie.HttpOnly || !cookie.Secure || cookie.Domain != "" || cookie.SameSite != http.SameSiteLaxMode {
			t.Errorf("%s: expected a secure, host-only login cookie at the absolute deadline", cookie.Name)
		}
	}
	check := func(cookie *http.Cookie, path string, headers map[string]string, wantIdle int64) {
		t.Helper()
		handler, station, origin := f.runtime.UserHandler(), host.StationUser, "https://user.example"
		if cookie == admin {
			handler, station, origin = f.runtime.AdminHandler(), host.StationAdmin, "https://admin.example"
		}
		r := request(t, handler, station, http.MethodGet, origin+path, "", []*http.Cookie{cookie}, headers)
		if r.Code != http.StatusOK {
			t.Fatalf("%s: HTTP %d", path, r.Code)
		}
		if countSessionCookies(r.Result(), cookie.Name) != 0 {
			t.Errorf("%s: reissued the login cookie", path)
		}
		var idle, absolute int64
		if err := f.store.ReadDB().QueryRow("SELECT expires_at,absolute_expires_at FROM sessions WHERE token_hash=?", sessionLookupHash(cookie.Value)).Scan(&idle, &absolute); err != nil {
			t.Fatal(err)
		}
		if idle != authTestNow+wantIdle || absolute != authTestNow+180 {
			t.Errorf("%s: stored idle and absolute deadlines %d, %d", path, idle, absolute)
		}
	}
	for _, headers := range []map[string]string{nil, {"Sec-Fetch-Site": "same-origin"}, {"X-Session-Renewal": "on-change"}} {
		check(user, "/api/session", headers, 120)
		check(user, "/api/optional-read", headers, 120)
		check(admin, "/admin/api/session", headers, 120)
	}
	f.clock.Add(29 * time.Second)
	check(user, "/api/me", nil, 120)
	f.clock.Add(time.Second)
	check(user, "/api/optional-read", nil, 150)
	check(user, "/api/session", nil, 150)
	check(admin, "/admin/api/session", nil, 150)
	f.clock.Add(time.Minute)
	check(user, "/api/session", nil, 180)
	check(admin, "/admin/api/session", nil, 180)
	// Both sessions still work beyond the original idle deadline.
	f.clock.Add(31 * time.Second)
	check(user, "/api/session", nil, 180)
	check(admin, "/admin/api/session", nil, 180)
}

func TestConcurrentBrowserReadsNeverReinstallTheSession(t *testing.T) {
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
	if total != 0 {
		t.Errorf("got %d login cookies during concurrent renewal", total)
	}
}

func TestBrowserAssociationTracksValidUsersWithoutReissuingSessions(t *testing.T) {
	f := newRuntimeFixture(t, func(c *RuntimeConfig) { c.SessionIdleTTL = 2 * time.Hour; c.SessionAbsoluteTTL = 24 * time.Hour })
	first, login := browserLogin(t, f, "same-device-first", nil)
	browser := responseCookie(t, login, BrowserAuditCookieName)
	now := f.clock.Now().Unix()
	check := func(session *http.Cookie, want int) {
		t.Helper()
		r := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodGet, "https://user.example/api/session", "", []*http.Cookie{session, browser}, nil)
		if r.Code != want || countSessionCookies(r.Result(), UserSessionCookieName) != 0 || countSessionCookies(r.Result(), BrowserAuditCookieName) != 0 {
			t.Errorf("session response %d, expected %d without rewriting either cookie", r.Code, want)
		}
	}
	observations := func(count int, oldest, newest int64) {
		t.Helper()
		var users, devices int
		var firstSeen, lastSeen, earliestExpiry, latestExpiry int64
		if err := f.store.ReadDB().QueryRow("SELECT count(DISTINCT user_id),count(DISTINCT browser_digest),min(last_seen),max(last_seen),min(expires_at),max(expires_at) FROM browser_associations").Scan(&users, &devices, &firstSeen, &lastSeen, &earliestExpiry, &latestExpiry); err != nil {
			t.Fatal(err)
		}
		if users != count || devices != 1 || firstSeen != oldest || lastSeen != newest || earliestExpiry != now+30*86400 || latestExpiry != earliestExpiry {
			t.Errorf("unexpected associations: %d users, %d devices, last seen %d to %d, expiry %d to %d", users, devices, firstSeen, lastSeen, earliestExpiry, latestExpiry)
		}
	}
	f.clock.Add(31 * time.Second)
	check(first, http.StatusOK)
	observations(1, now, now)
	second, next := browserLogin(t, f, "same-device-second", browser)
	if countSessionCookies(next.Result(), BrowserAuditCookieName) != 0 {
		t.Fatal("second login replaced the browser identifier")
	}
	observations(2, now, now+31)
	f.clock.Add(time.Hour)
	check(second, http.StatusOK)
	observations(2, now, now+3631)
	logout := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodPost, "https://user.example/api/auth/logout", "", []*http.Cookie{second, browser}, map[string]string{"Origin": "https://user.example"})
	if logout.Code != http.StatusNoContent || countSessionCookies(logout.Result(), BrowserAuditCookieName) != 0 {
		t.Fatal("logout altered browser evidence")
	}
	f.clock.Add(2 * time.Hour)
	check(second, http.StatusUnauthorized)
	check(first, http.StatusUnauthorized)
	observations(2, now, now+3631)
}
