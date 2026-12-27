package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/appearance"
	"github.com/waiting-here/NonbiriAPI/internal/elevation"
	"github.com/waiting-here/NonbiriAPI/internal/gacha"
	"github.com/waiting-here/NonbiriAPI/internal/lifecycle"
)

func TestAppearanceFollowsTheAccountThatOpenedThePanel(t *testing.T) {
	f := newActivityWireFixture(t)
	first, second := f.users[0], f.users[1]
	call := func(method string, cookie *http.Cookie, expected string, status int) {
		t.Helper()
		body := ""
		headers := map[string]string{"Origin": "http://" + f.cfg.UserHost, "X-Expected-User-ID": expected}
		if method == http.MethodPost {
			headers["Content-Type"] = "application/json"
			body = `{"selected":"heart-moment","moment":"cover:permanent"}`
		}
		out := testApplicationRequest(t, f.app.Load().handler, method, f.cfg.UserHost, "/api/appearance", body, []*http.Cookie{cookie}, headers)
		if out.Code != status {
			t.Errorf("appearance %s: status %d, want %d", method, out.Code, status)
		}
		if len(out.Header().Values("Set-Cookie")) != 0 {
			t.Errorf("bound %s could reinstall a previous login", method)
		}
	}
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		call(method, second.Cookie, first.ID, http.StatusConflict)
		call(method, first.Cookie, first.ID, http.StatusOK)
	}
	for _, tc := range []struct {
		cookie *http.Cookie
		want   string
	}{{first.Cookie, "heart-moment"}, {second.Cookie, "default"}} {
		got := f.call(http.MethodGet, "/api/appearance", nil, tc.cookie, false)
		if got["selected"] != tc.want {
			t.Errorf("appearance: got %v, want %s", got["selected"], tc.want)
		}
	}
}

func newGachaWireFixture(t *testing.T) *imageBrowserFixture {
	t.Helper()
	f := newActivityWireFixture(t)
	if _, err := f.store.DB().Exec("INSERT INTO site_config(key,value,updated_at) VALUES('site_timezone_offset_minutes','480',0) ON CONFLICT(key) DO UPDATE SET value='480'"); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestGachaFollowsTheAccountThatOpenedTheActivity(t *testing.T) {
	f := newGachaWireFixture(t)
	first, second := f.users[0], f.users[1]
	call := func(path string, cookie *http.Cookie, status int, key, input string, expected ...string) {
		t.Helper()
		method := http.MethodGet
		if input != "" {
			method = http.MethodPost
		}
		req := httptest.NewRequest(method, "http://"+f.cfg.UserHost+"/api/gacha/"+path, strings.NewReader(input))
		req.AddCookie(cookie)
		for _, id := range expected {
			req.Header.Add("X-Expected-User-ID", id)
		}
		if input != "" {
			req.Header.Set("Origin", "http://"+f.cfg.UserHost)
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Idempotency-Key", key)
		}
		out := httptest.NewRecorder()
		f.app.Load().handler.ServeHTTP(out, req)
		if out.Code != status {
			t.Errorf("%s: status %d, want %d", path, out.Code, status)
		}
		if status == http.StatusConflict && !strings.Contains(out.Body.String(), `"refresh_required"`) {
			t.Errorf("%s: expected a session refresh without exposing activity data", path)
		}
		if len(out.Header().Values("Set-Cookie")) != 0 {
			t.Errorf("%s: bound response could reinstall a previous login", path)
		}
	}
	const enter = `{"action":"enter"}`
	const draw = `{"action":"draw","pool_id":"permanent","quantity":1}`
	for _, user := range f.users[:2] {
		call("actions", user.Cookie, http.StatusOK, "enter-0123456789abcdef", enter, user.ID)
	}
	for _, path := range []string{"entry", "state", "history"} {
		call(path, first.Cookie, http.StatusOK, "", "", first.ID)
		call(path, second.Cookie, http.StatusConflict, "", "", first.ID)
		call(path, first.Cookie, http.StatusBadRequest, "", "", first.ID, first.ID)
	}
	const key = "draw-0123456789abcdef1"
	call("actions", second.Cookie, http.StatusConflict, key, draw, first.ID)
	call("actions", second.Cookie, http.StatusBadRequest, key, draw, second.ID, first.ID)
	for range 2 {
		call("actions", first.Cookie, http.StatusOK, key, draw, first.ID)
	}
	for i, user := range f.users[:2] {
		history := f.call(http.MethodGet, "/api/gacha/history", nil, user.Cookie, false)
		if got := len(history["items"].([]any)); got != 1-i {
			t.Errorf("player %d: got %d draws, want %d", i, got, 1-i)
		}
	}
}

func TestGachaRootSessionCSRFReplayExportAndDeletion(t *testing.T) {
	f := newGachaWireFixture(t)
	user := f.users[0]
	// Reading appearance does not enter the activity or grant welcome tickets.
	fresh := f.call("GET", "/api/appearance", nil, user.Cookie, false)
	if fresh["selected"] != "default" || len(fresh["unlocked"].([]any)) != 2 || len(fresh["visible"].([]any)) != 2 || fresh["moment"] != "cover:permanent" {
		t.Fatal(fresh)
	}
	var profiles int
	if err := f.store.DB().QueryRow("SELECT count(*) FROM gacha_profiles").Scan(&profiles); err != nil || profiles != 0 {
		t.Fatal("appearance granted activity rewards", profiles, err)
	}

	request := func(key, body string) *http.Request {
		r, _ := http.NewRequest("POST", "http://"+f.cfg.UserHost+"/api/gacha/actions", strings.NewReader(body))
		r.Host = f.cfg.UserHost
		r.Header.Set("Origin", "http://"+f.cfg.UserHost)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Idempotency-Key", key)
		r.AddCookie(user.Cookie)
		return r
	}
	call := func(key, body string) gacha.Outcome {
		t.Helper()
		key += strings.Repeat("x", max(0, 22-len(key)))
		r := testApplicationRequest(t, f.app.Load().handler, "POST", f.cfg.UserHost, "/api/gacha/actions", body, []*http.Cookie{user.Cookie}, map[string]string{
			"Origin": "http://" + f.cfg.UserHost, "Content-Type": "application/json", "Idempotency-Key": key,
		})
		if r.Code != http.StatusOK {
			t.Fatalf("action failed: %d %s", r.Code, r.Body.String())
		}
		var out gacha.Outcome
		if err := json.Unmarshal(r.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	out := call("enter-0123456789abcdef", `{"action":"enter"}`)
	if out.Snapshot.Tickets["permanent"] != 10 || len(out.Snapshot.Pools) != 1 {
		t.Fatal(out)
	}
	out = call("draw-0123456789abcdef", `{"action":"draw","pool_id":"permanent","quantity":10}`)
	firstID := out.Draw.ID
	foundSSR := false
	for _, item := range out.Draw.Items {
		if strings.HasPrefix(item.CardID, "g-") {
			foundSSR = true
		}
	}
	if !foundSSR || out.Snapshot.Newcomer || out.Snapshot.Tickets["permanent"] != 0 {
		t.Fatal(out)
	}
	replay := call("draw-0123456789abcdef", `{"action":"draw","pool_id":"permanent","quantity":10}`)
	if replay.Draw.ID != firstID || replay.Snapshot.Tickets["permanent"] != 0 {
		t.Fatal("retry charged or rerolled")
	}
	other := f.call("GET", "/api/gacha/state", nil, f.users[1].Cookie, false)
	if len(other["owned"].(map[string]any)) != 0 {
		t.Fatal("cross-user collection")
	}
	for _, body := range []string{`{"action":"enter","user_id":1}`, `{"action":"draw","action":"enter"}`, `{"action":"buy","ticket":"permanent","quantity":null,"revision":1}`, `{"action":"enter"}{}`} {
		r := testApplicationRequest(t, f.app.Load().handler, "POST", f.cfg.UserHost, "/api/gacha/actions", body, []*http.Cookie{user.Cookie}, map[string]string{
			"Origin": "http://" + f.cfg.UserHost, "Content-Type": "application/json", "Idempotency-Key": "invalid-0123456789abcdef",
		})
		if r.Code != http.StatusBadRequest {
			t.Fatalf("ambiguous body admitted: %d", r.Code)
		}
	}
	r := request("csrf-0123456789abcdef", `{"action":"check-in"}`)
	r.Header.Set("Origin", "https://untrusted.example")
	rejected := httptest.NewRecorder()
	f.app.Load().handler.ServeHTTP(rejected, r)
	if rejected.Code != http.StatusForbidden {
		t.Fatalf("csrf accepted: %d", rejected.Code)
	}
	if res := f.request("GET", "/admin/api/gacha", nil, user.Cookie, true); res.Code != http.StatusUnauthorized && res.Code != http.StatusForbidden {
		t.Fatalf("user reached admin config: %d", res.Code)
	}
	call("purchase-0123456789", `{"action":"buy","ticket":"permanent","quantity":1,"revision":1}`)
	userID, err := strconv.ParseInt(user.ID, 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	for _, product := range []string{"bulk-permanent", "bulk-limited"} {
		body := `{"action":"redeem","product":"` + product + `","revision":1}`
		bought := call(product+"-0123456789", body)
		replayed := call(product+"-0123456789", body)
		if len(bought.Snapshot.Redeemed) == 0 || replayed.Snapshot.Credits != bought.Snapshot.Credits ||
			replayed.Snapshot.Tickets["permanent"] != bought.Snapshot.Tickets["permanent"] ||
			replayed.Snapshot.Tickets["limited"] != bought.Snapshot.Tickets["limited"] {
			t.Fatal("bulk replay changed its grant", bought, replayed)
		}
	}
	// Both acquisition sources unlock an appearance without switching it.
	for _, card := range []struct{ id, source string }{{"l-chatgpt", "draw"}, {"m-deepseek", "shop"}} {
		if _, err := f.store.DB().Exec("INSERT INTO gacha_owned(user_id,card_id,obtained_at,source) VALUES(?,?,1800000000,?)", userID, card.id, card.source); err != nil {
			t.Fatal(err)
		}
	}
	unlocked := f.call("GET", "/api/appearance", nil, user.Cookie, false)
	if unlocked["selected"] != "default" || len(unlocked["unlocked"].([]any)) != 4 || len(unlocked["visible"].([]any)) != 4 {
		t.Fatal(unlocked)
	}
	choose := func(cookie *http.Cookie, body, origin string) *httptest.ResponseRecorder {
		return testApplicationRequest(t, f.app.Load().handler, "POST", f.cfg.UserHost, "/api/appearance", body, []*http.Cookie{cookie}, map[string]string{"Content-Type": "application/json", "Origin": origin})
	}
	origin := "http://" + f.cfg.UserHost
	for _, moment := range []string{"card:m-deepseek", "illustration:m"} {
		if denied := choose(f.users[1].Cookie, `{"selected":"heart-moment","moment":"`+moment+`"}`, origin); denied.Code != http.StatusForbidden {
			t.Fatal("unowned moment allowed", denied.Code)
		}
		if selected := choose(user.Cookie, `{"selected":"heart-moment","moment":"`+moment+`"}`, origin); selected.Code != http.StatusOK {
			t.Fatal(selected.Code, selected.Body.String())
		}
	}
	if denied := choose(user.Cookie, `{"selected":"heart-moment","moment":"cover:m"}`, origin); denied.Code != http.StatusForbidden {
		t.Fatal("unopened cover allowed", denied.Code)
	}
	for _, id := range []string{"celestial", "wandering"} {
		selected := choose(user.Cookie, `{"selected":"`+id+`"}`, origin)
		if selected.Code != http.StatusOK {
			t.Fatal(selected.Code, selected.Body.String())
		}
	}
	if _, err := f.store.DB().Exec("UPDATE user_appearance SET updated_at=1800000000 WHERE user_id=?", userID); err != nil {
		t.Fatal(err)
	}
	repeat := choose(user.Cookie, `{"selected":"wandering"}`, origin)
	var repeated appearance.State
	if err := json.Unmarshal(repeat.Body.Bytes(), &repeated); err != nil || repeated.UpdatedAt == nil || *repeated.UpdatedAt != 1800000000 {
		t.Fatal(repeat.Body.String(), err)
	}
	if locked := choose(f.users[1].Cookie, `{"selected":"celestial"}`, origin); locked.Code != http.StatusForbidden {
		t.Fatal("another account used locked appearance", locked.Code)
	}
	for _, body := range []string{`{"selected":"unknown"}`, `{"selected":"default","user_id":1}`, `{"selected":"default","selected":"wandering"}`, `{"selected":null}`, `{"selected":"default","moment":"cover:permanent"}`, `{"selected":"heart-moment","moment":"card:m-deepseek","moment":"cover:permanent"}`} {
		if bad := choose(user.Cookie, body, origin); bad.Code != http.StatusBadRequest {
			t.Fatal("ambiguous appearance selection", bad.Code)
		}
	}
	if bad := choose(user.Cookie, `{"selected":"default"}`, "https://untrusted.example"); bad.Code != http.StatusForbidden {
		t.Fatal("appearance CSRF accepted", bad.Code)
	}
	otherAppearance := f.call("GET", "/api/appearance", nil, f.users[1].Cookie, false)
	if otherAppearance["selected"] != "default" || len(otherAppearance["unlocked"].([]any)) != 2 || len(otherAppearance["visible"].([]any)) != 2 {
		t.Fatal("cross-account appearance", otherAppearance)
	}
	binding := sha256.Sum256([]byte(user.Cookie.Value))
	lifecycleCall := func(path, body string) []byte {
		t.Helper()
		token, _, err := f.app.Load().authRuntime.ElevationManager().IssueBound(userID, elevation.KindUser, hex.EncodeToString(binding[:]))
		if err != nil {
			t.Fatal(err)
		}
		result := testApplicationRequest(t, f.app.Load().handler, "POST", f.cfg.UserHost, path, body, []*http.Cookie{user.Cookie}, map[string]string{
			"Content-Type": "application/json", "Origin": "http://" + f.cfg.UserHost, "X-Elevated-Token": token,
		})
		if result.Code != http.StatusOK && result.Code != http.StatusNoContent {
			t.Fatalf("lifecycle: %d %s", result.Code, result.Body.String())
		}
		return result.Body.Bytes()
	}
	var document lifecycle.ExportDocument
	if err = json.Unmarshal(lifecycleCall("/api/account/export", ""), &document); err != nil {
		t.Fatal(err)
	}
	var appearanceExport appearance.State
	if err := json.Unmarshal(document.Appearance, &appearanceExport); err != nil || appearanceExport.Visible != nil || appearanceExport.Moments != nil || appearanceExport.Moment != "illustration:m" || appearanceExport.Selected != "wandering" || len(appearanceExport.Unlocked) != 4 {
		t.Fatal("appearance export", appearanceExport, err)
	}
	var exported gacha.UserExport
	if err = json.Unmarshal(document.Gacha, &exported); err != nil || len(exported.Draws) != 1 || len(exported.Operations) != 5 || exported.Balance[0] != 11 || exported.Balance[1] != 10 || len(exported.Claims) != 2 || len(exported.Owned) == 0 {
		t.Fatal(exported, err)
	}
	if strings.Contains(string(document.Gacha), "request_hash") || strings.Contains(string(document.Gacha), "key_hash") {
		t.Fatal("export leaked recovery hashes")
	}
	lifecycleCall("/api/account/delete", `{"confirm":"DELETE"}`)
	for _, table := range []string{"user_appearance", "gacha_profiles", "gacha_pity", "gacha_owned", "gacha_claims", "gacha_draws"} {
		var count int
		if err = f.store.DB().QueryRow("SELECT count(*) FROM "+table+" WHERE user_id=?", userID).Scan(&count); err != nil || count != 0 {
			t.Fatal(table, count, err)
		}
	}
	var count int
	if err = f.store.DB().QueryRow("SELECT count(*) FROM gacha_operations WHERE user_id IS NULL AND key_hash IS NULL AND request_hash IS NULL").Scan(&count); err != nil || count != 5 {
		t.Fatal(count, err)
	}
	if late := choose(user.Cookie, `{"selected":"default"}`, origin); late.Code != http.StatusUnauthorized {
		t.Fatal("deleted account changed appearance", late.Code)
	}
	if late := f.request("POST", "/api/gacha/actions", map[string]string{"action": "enter"}, user.Cookie, false); late.Code != http.StatusUnauthorized {
		t.Fatal("deleted account admitted", late.Code)
	}
}
