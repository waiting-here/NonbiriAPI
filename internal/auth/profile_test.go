package auth

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/host"
)

const profileIdempotencyKey = "profile_key_1234567890AB"

func TestPatchMeStrictIdempotentAndReauthorizesReplay(t *testing.T) {
	f := newRuntimeFixture(t, nil)
	cookie := loginUser(t, f, "profile", "")
	if _, err := f.store.DB().Exec(`INSERT INTO game_user_preferences(user_id,tutorial_rps_seen,game_profile_public,updated_at) VALUES(1,1,0,1)`); err != nil {
		t.Fatal(err)
	}
	handler := f.runtime.UserHandler()
	patch := func(body, key string) *httptest.ResponseRecorder {
		headers := map[string]string{"Content-Type": "application/json"}
		if key != "" {
			headers["Idempotency-Key"] = key
		}
		return request(t, handler, host.StationUser, http.MethodPatch, "https://user.example/api/me", body, []*http.Cookie{cookie}, headers)
	}
	for name, input := range map[string]string{"unknown": `{"lang":"en","extra":true}`, "discord gate": `{"discord_gate_policy":"exempt"}`, "duplicate": `{"lang":"en","lang":"zh"}`, "null": `{"lang":null}`, "trailing": `{"lang":"en"} {}`} {
		t.Run(name, func(t *testing.T) {
			rec := patch(input, profileIdempotencyKey)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
			}
		})
	}
	if rec := patch(`{"lang":"en"}`, ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("missing key=%d %s", rec.Code, rec.Body.String())
	}
	if rec := patch(`{"lang":"en"}`, "short"); rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid key=%d %s", rec.Code, rec.Body.String())
	}
	first := patch(`{"lang":"en","game_profile_public":true}`, profileIdempotencyKey)
	if first.Code != http.StatusOK {
		t.Fatalf("first=%d %s", first.Code, first.Body.String())
	}
	var envelope UserEnvelope
	if err := json.Unmarshal(first.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	if envelope.User.Lang != "en" || !envelope.User.GameProfilePublic {
		t.Fatalf("envelope=%+v", envelope.User)
	}
	var gamePublic int
	if err := f.store.DB().QueryRow(`SELECT game_profile_public FROM game_user_preferences WHERE user_id=1`).Scan(&gamePublic); err != nil || gamePublic != 1 {
		t.Fatalf("leaderboard preference=%d, error=%v", gamePublic, err)
	}
	replay := patch(`{"lang":"en","game_profile_public":true}`, profileIdempotencyKey)
	if replay.Code != http.StatusOK || replay.Body.String() != first.Body.String() {
		t.Fatalf("replay=%d %s want=%s", replay.Code, replay.Body.String(), first.Body.String())
	}
	mismatch := patch(`{"lang":"zh","game_profile_public":true}`, profileIdempotencyKey)
	if mismatch.Code != http.StatusConflict {
		t.Fatalf("mismatch=%d %s", mismatch.Code, mismatch.Body.String())
	}
	if _, err := f.store.DB().Exec(`UPDATE users SET is_banned=1 WHERE id=1`); err != nil {
		t.Fatal(err)
	}
	denied := patch(`{"lang":"en","game_profile_public":true}`, profileIdempotencyKey)
	if denied.Code != http.StatusForbidden {
		t.Fatalf("replay after ban=%d %s", denied.Code, denied.Body.String())
	}
}

func TestPatchMeReplayRejectsReplacedSession(t *testing.T) {
	f := newRuntimeFixture(t, nil)
	old := loginUser(t, f, "first-profile", "")
	headers := map[string]string{"Content-Type": "application/json", "Idempotency-Key": profileIdempotencyKey}
	first := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodPatch, "https://user.example/api/me", `{"lang":"en"}`, []*http.Cookie{old}, headers)
	if first.Code != http.StatusOK {
		t.Fatalf("first=%d %s", first.Code, first.Body.String())
	}
	replacement := loginUser(t, f, "replacement-profile", "")
	if replacement.Value == old.Value {
		t.Fatal("session was not replaced")
	}
	replay := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodPatch, "https://user.example/api/me", `{"lang":"en"}`, []*http.Cookie{old}, headers)
	if replay.Code != http.StatusUnauthorized {
		t.Fatalf("old replay=%d %s", replay.Code, replay.Body.String())
	}
}

func TestCharityPreferenceIsIndependentAndIdempotent(t *testing.T) {
	f := newRuntimeFixture(t, nil)
	cookie := loginUser(t, f, "charity-profile", "")
	patch := func(body, key string) *httptest.ResponseRecorder {
		return request(t, f.runtime.UserHandler(), host.StationUser, http.MethodPatch, "https://user.example/api/me", body, []*http.Cookie{cookie}, map[string]string{"Content-Type": "application/json", "Idempotency-Key": key})
	}
	for _, body := range []string{`{"charity_profile_public":null}`, `{"charity_profile_public":"true"}`, `{"charity_profile_public":true,"charity_profile_public":false}`} {
		if rec := patch(body, profileIdempotencyKey); rec.Code != http.StatusBadRequest {
			t.Fatal(rec.Code, rec.Body.String())
		}
	}
	first := patch(`{"charity_profile_public":true}`, profileIdempotencyKey)
	if first.Code != http.StatusOK {
		t.Fatal(first.Code, first.Body.String())
	}
	var got UserEnvelope
	if err := json.Unmarshal(first.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !got.User.CharityProfilePublic || got.User.GameProfilePublic || got.User.AutomaticRestrictions == nil {
		t.Fatal(got.User)
	}
	replay := patch(`{"charity_profile_public":true}`, profileIdempotencyKey)
	if replay.Code != http.StatusOK || replay.Body.String() != first.Body.String() {
		t.Fatal("replay differs", replay.Code, replay.Body.String())
	}
	if conflict := patch(`{"charity_profile_public":false}`, profileIdempotencyKey); conflict.Code != http.StatusConflict {
		t.Fatal("changed replay accepted", conflict.Code)
	}
}

func TestForegroundLanguageOrderingAccountAndSession(t *testing.T) {
	f := newRuntimeFixture(t, nil)
	first := loginUser(t, f, "foreground-first", "")
	account := "1"
	probe := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodHead, "https://user.example/api/me/foreground-language", "", []*http.Cookie{first}, nil)
	if probe.Code != http.StatusNoContent || probe.Body.Len() != 0 || probe.Header().Get("Set-Cookie") != "" || probe.Header().Get("X-Server-Time-Ms") != strconv.FormatInt(f.clock.Now().UnixMilli(), 10) {
		t.Fatal("foreground clock probe", probe.Code, probe.Header())
	}
	var count int
	if err := f.store.ReadDB().QueryRow(`SELECT COUNT(*) FROM user_foreground_languages`).Scan(&count); err != nil || count != 0 {
		t.Fatal("clock probe created observation", count, err)
	}
	observe := func(cookie *http.Cookie, account, lang string, at int64) int {
		data, err := json.Marshal(map[string]any{"user_id": account, "lang": lang, "observed_at_ms": at})
		if err != nil {
			t.Fatal(err)
		}
		response := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodPut, "https://user.example/api/me/foreground-language", string(data), []*http.Cookie{cookie}, map[string]string{"Content-Type": "application/json"})
		if response.Header().Get("Set-Cookie") != "" {
			t.Fatal("observation reinstalled session cookie")
		}
		return response.Code
	}
	if got := observe(first, account, "zh", 1000); got != 204 {
		t.Fatal("first observation", got)
	}
	second := loginUser(t, f, "foreground-second", "")
	if got := observe(second, account, "en", 2000); got != 204 {
		t.Fatal("second device", got)
	}
	if got := observe(second, account, "zh", 1000); got != 204 {
		t.Fatal("delayed observation", got)
	}
	if got := observe(first, account, "zh", 3000); got != 401 {
		t.Fatal("retired session", got)
	}
	if got := observe(second, "2", "zh", 3000); got != 409 {
		t.Fatal("switched account", got)
	}
	if got := observe(second, account, "fr", 3000); got != 400 {
		t.Fatal("unsupported display", got)
	}
	refresh := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodGet, "https://user.example/api/session", "", []*http.Cookie{second}, map[string]string{"Accept-Language": "zh-CN"})
	if refresh.Code != 200 || refresh.Header().Get("X-Server-Time-Ms") != strconv.FormatInt(f.clock.Now().UnixMilli(), 10) {
		t.Fatal("missing server clock", refresh.Code)
	}
	patch := request(t, f.runtime.UserHandler(), host.StationUser, http.MethodPatch, "https://user.example/api/me", `{"lang":"en"}`, []*http.Cookie{second}, map[string]string{"Content-Type": "application/json", "Idempotency-Key": profileIdempotencyKey, "X-Expected-User-ID": "2"})
	if patch.Code != 409 || patch.Header().Get("Set-Cookie") != "" {
		t.Fatal("cross-account explicit choice", patch.Code, patch.Header())
	}
	var explicit, display string
	var at int64
	if err := f.store.ReadDB().QueryRow(`SELECT u.lang,f.lang,f.observed_at_ms FROM users u JOIN user_foreground_languages f ON f.user_id=u.id WHERE u.id=1`).Scan(&explicit, &display, &at); err != nil || explicit != "" || display != "en" || at != 2000 {
		t.Fatal("background refresh, rejected write or late display changed state", explicit, display, at, err)
	}
}
