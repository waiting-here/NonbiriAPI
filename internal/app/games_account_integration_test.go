package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

func TestGamesFollowTheAccountThatOpenedThePage(t *testing.T) {
	f := newGameWireFixture(t)
	const change = `{"expected_revision":"2","steadycatch":{"enabled":true,"price":"3","first_clear_reward":"0"}}`
	cfg := testApplicationRequest(t, f.app.handler, http.MethodPatch, auditAdminHost, "/admin/api/games/config", change, f.adminCookies, map[string]string{
		"Origin":          "http://" + auditAdminHost,
		"Content-Type":    "application/json",
		"Idempotency-Key": strings.Repeat("U", 22),
	})
	if cfg.Code != 200 {
		t.Fatalf("set price: %d %s", cfg.Code, cfg.Body.String())
	}
	user := strconv.FormatInt(f.userID, 10)
	other := strconv.FormatInt(f.userID+1, 10)
	call := func(path, body string, want int, ids ...string) string {
		t.Helper()
		method := http.MethodGet
		if body != "" {
			method = http.MethodPost
		}
		req := httptest.NewRequest(method, "http://"+auditUserHost+path, strings.NewReader(body))
		for _, c := range f.cookies {
			req.AddCookie(c)
		}
		for _, id := range ids {
			req.Header.Add("X-Expected-User-ID", id)
		}
		if body != "" {
			req.Header.Set("Origin", "http://"+auditUserHost)
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Idempotency-Key", "catch-account-1234567890")
		}
		w := httptest.NewRecorder()
		f.app.handler.ServeHTTP(w, req)
		if w.Code != want {
			t.Errorf("%s: got status %d, want %d", path, w.Code, want)
		}
		if want == 409 && !strings.Contains(w.Body.String(), `"account_changed"`) {
			t.Errorf("%s: want a distinct account change", path)
		}
		if len(ids) > 0 && len(w.Header().Values("Set-Cookie")) > 0 {
			t.Errorf("%s: bound call must not reinstall the session cookie", path)
		}
		return w.Body.String()
	}
	balance := func() string {
		t.Helper()
		var v struct {
			Balance string `json:"balance"`
		}
		if err := json.Unmarshal([]byte(call("/api/games", "", 200, user)), &v); err != nil || v.Balance == "" {
			t.Fatal("missing balance")
		}
		return v.Balance
	}
	before := balance()
	call("/api/games", "", 200)
	for _, path := range []string{"/api/games", "/api/games/steady-catch/session", "/api/games/fishing/state", "/api/games/lake-notes/profile"} {
		call(path, "", 409, other)
		call(path, "", 400, user, user)
	}
	const start = "/api/games/steady-catch/sessions"
	call(start, "{}", 409, other)
	call(start, "{}", 400, user, user)
	call("/api/games/lake-notes/exchange", "{}", 409, other)
	if balance() != before || strings.TrimSpace(call("/api/games/steady-catch/session", "", 200, user)) != "null" {
		t.Fatal("wrong account created or charged a game")
	}
	call(start, "{}", 200, user)
	after := balance()
	if before == after {
		t.Fatal("the matching account did not pay the price")
	}
	call(start, "{}", 200, user)
	if balance() != after {
		t.Fatal("duplicate start charged twice")
	}
}
