package auth

import (
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/host"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
)

func TestCallback503StagesThroughBrowser(t *testing.T) {
	for _, tc := range []struct {
		name                        string
		tokenStatus, identityStatus int
		response                    string
		want                        int
		bucket                      string
	}{
		{"token connection lost", 0, 0, "", 503, "token.no_status"},
		{"token throttled", 429, 0, "private-provider", 503, "token.rate_limited"},
		{"token denied", 400, 0, "private-provider", 401, ""},
		{"token invalid data", 200, 0, "private-provider", 503, "token.unreadable"},
		{"identity server failure", 200, 502, "private-provider", 503, "identity.server_error"},
		{"identity invalid data", 200, 200, "private-provider", 503, "identity.unreadable"},
		{"identity denied", 200, 403, "{}", 401, ""},
		{"identity unreadable denial", 200, 403, "private-provider", 503, "identity.other_status"},
		{"registration configuration missing", 200, 200, `{"id":"private-test","username":"private-user"}`, 503, "configuration"},
		{"registration closed", 200, 200, `{"id":"private-test","username":"private-user"}`, 302, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var tokens, identities atomic.Int32
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/token":
					tokens.Add(1)
					if tc.tokenStatus == 0 {
						panic(http.ErrAbortHandler)
					}
					w.WriteHeader(tc.tokenStatus)
					if tc.identityStatus != 0 {
						_, _ = io.WriteString(w, `{"access_token":"private-access"}`)
						return
					}
				case "/users/@me":
					identities.Add(1)
					w.WriteHeader(tc.identityStatus)
				default:
					t.Errorf("unexpected request")
					w.WriteHeader(500)
					return
				}
				_, _ = io.WriteString(w, tc.response)
			}))
			defer server.Close()
			provider, err := NewHTTPDiscordProvider(HTTPDiscordProviderConfig{ClientID: "client", ClientSecret: "private-secret", APIBaseURL: server.URL, TokenEndpoint: server.URL + "/token", HTTPClient: server.Client()})
			if err != nil {
				t.Fatal(err)
			}
			f := newRuntimeFixture(t, func(c *RuntimeConfig) { c.Provider = provider })
			switch tc.name {
			case "registration configuration missing":
				if _, err := f.store.DB().Exec("DELETE FROM site_config WHERE key='registration_open'"); err != nil {
					t.Fatal(err)
				}
			case "registration closed":
				if _, err := f.store.DB().Exec("UPDATE site_config SET value='0' WHERE key='registration_open'"); err != nil {
					t.Fatal(err)
				}
			}
			p := observability.NewPerformance()
			h := browserAuthHandler(t, f)
			start := request(t, h, host.StationUser, http.MethodGet, "https://user.example/api/auth/discord/start?route_id=account", "", nil, browserHeaders)
			if start.Code != 302 {
				t.Fatalf("start=%d", start.Code)
			}
			authorize, err := url.Parse(start.Header().Get("Location"))
			if err != nil {
				t.Fatal(err)
			}
			target := "https://user.example/api/auth/discord/callback?code=private-code&state=" + url.QueryEscape(authorize.Query().Get("state"))
			res := request(t, p.Wrap(h), host.StationUser, http.MethodGet, target, "", []*http.Cookie{responseCookie(t, start, OAuthStateCookieName)}, browserHeaders)
			var identityRequests int32
			if tc.identityStatus != 0 {
				identityRequests = 1
			}
			if res.Code != tc.want || tokens.Load() != 1 || identities.Load() != identityRequests {
				t.Fatalf("status=%d token=%d identity=%d", res.Code, tokens.Load(), identities.Load())
			}
			if tc.want == 302 && res.Header().Get("Location") != "/registration-closed" {
				t.Fatal("wrong redirect")
			}
			if tc.want == 503 && !strings.Contains(res.Body.String(), "Sign-in is temporarily unavailable") {
				t.Fatal("missing explanation")
			}
			var want map[string]int64
			if tc.bucket != "" {
				want = map[string]int64{tc.bucket: 1}
			}
			matched := false
			rows := p.Drain()
			for _, row := range rows {
				if row.Route != "/api/auth/discord/callback" {
					if row.DiscordCallback503 != nil {
						t.Fatal("counter outside callback")
					}
					continue
				}
				if matched || row.Completed != 1 || !maps.Equal(want, row.DiscordCallback503) {
					t.Fatalf("row=%+v", row)
				}
				matched = true
			}
			encoded, err := json.Marshal(rows)
			if err != nil || !matched || strings.Contains(string(encoded), "private") || strings.Contains(string(encoded), server.URL) || strings.Contains(res.Body.String(), "private-") {
				t.Fatal("missing callback row or private callback material exposed")
			}
		})
	}
}
