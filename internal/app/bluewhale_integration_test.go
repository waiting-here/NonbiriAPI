package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/elevation"
	"github.com/waiting-here/NonbiriAPI/internal/game/bluewhale"
	"github.com/waiting-here/NonbiriAPI/internal/lifecycle"
)

func TestBlueWhaleRoutesAndMaintenanceSettlement(t *testing.T) {
	f := newGameWireFixture(t)
	adminHeaders := map[string]string{"Content-Type": "application/json", "Origin": "http://" + auditAdminHost, "Idempotency-Key": strings.Repeat("C", 22)}
	configured := testApplicationRequest(t, f.app.handler, "PATCH", auditAdminHost, "/admin/api/games/config", `{"expected_revision":"2","bluewhale":{"enabled":true,"price":"0","express_first_clear_reward":"0"}}`, f.adminCookies, adminHeaders)
	if configured.Code != 200 {
		t.Fatalf("configure: %d %s", configured.Code, configured.Body.String())
	}
	headers := map[string]string{"Content-Type": "application/json", "Origin": "http://" + auditUserHost, "Idempotency-Key": strings.Repeat("S", 22)}
	locked := testApplicationRequest(t, f.app.handler, "POST", auditUserHost, "/api/games/bluewhale/sessions?rules=3", `{"mode":"express","challenge":1,"expected_price":"0"}`, f.cookies, headers)
	if locked.Code != http.StatusBadRequest {
		t.Fatalf("locked challenge: %d %s", locked.Code, locked.Body.String())
	}
	ranked := testApplicationRequest(t, f.app.handler, "GET", auditUserHost, "/api/games/bluewhale/leaderboard?mode=endless&challenge=0", "", f.cookies, nil)
	var board bluewhale.Board
	if ranked.Code != http.StatusOK || json.Unmarshal(ranked.Body.Bytes(), &board) != nil || board.Mode != "endless" || board.Challenge == nil || *board.Challenge != 0 || board.Window != "7d" {
		t.Fatalf("initial leaderboard: %d %s", ranked.Code, ranked.Body.String())
	}
	started := testApplicationRequest(t, f.app.handler, "POST", auditUserHost, "/api/games/bluewhale/sessions?rules=3", `{"mode":"express","expected_price":"0"}`, f.cookies, headers)
	if started.Code != 200 {
		t.Fatalf("start: %d %s", started.Code, started.Body.String())
	}
	var session bluewhale.View
	if err := json.Unmarshal(started.Body.Bytes(), &session); err != nil {
		t.Fatal(err)
	}
	if session.Status != "playing" || session.Mode != "express" || session.Payment.General != "0" || session.Payment.Game != "0" {
		t.Fatalf("initial: %+v", session)
	}
	path := "/api/games/bluewhale/sessions/" + session.ID + "/finish"
	old := testApplicationRequest(t, f.app.handler, "POST", auditUserHost, path, `{"width":800,"height":600,"commands":"","retired":true}`, f.cookies, headers)
	if old.Code != http.StatusConflict || !strings.Contains(old.Body.String(), `"refresh_required"`) {
		t.Fatalf("old harbor cannot settle: %d %s", old.Code, old.Body.String())
	}
	path += "?rules=3"
	forged := testApplicationRequest(t, f.app.handler, "POST", auditUserHost, path, `{"revision":1,"action":"resume","until_tick":0,"inputs":[],"score":999999}`, f.cookies, headers)
	if forged.Code != 400 {
		t.Fatalf("forged score: %d", forged.Code)
	}
	counts := testApplicationRequest(t, f.app.handler, "GET", auditAdminHost, "/admin/api/games/active-counts", "", f.adminCookies, nil)
	if counts.Code != 200 || !strings.Contains(counts.Body.String(), `"game":"bluewhale"`) {
		t.Fatalf("counts: %d %s", counts.Code, counts.Body.String())
	}
	adminHeaders["Idempotency-Key"] = strings.Repeat("M", 22)
	closed := testApplicationRequest(t, f.app.handler, "POST", auditAdminHost, "/admin/api/maintenance/enable", `{"expected_revision":"2","reason":"fixture","confirmation":true}`, f.adminCookies, adminHeaders)
	if closed.Code != 200 {
		t.Fatalf("maintenance: %d %s", closed.Code, closed.Body.String())
	}
	read := testApplicationRequest(t, f.app.handler, "GET", auditUserHost, "/api/games/bluewhale/session", "", f.cookies, nil)
	if read.Code != 200 {
		t.Fatalf("continue read: %d %s", read.Code, read.Body.String())
	}
	harbor := testApplicationRequest(t, f.app.handler, "GET", auditUserHost, "/api/games/bluewhale/state", "", f.cookies, nil)
	var state bluewhale.State
	if harbor.Code != http.StatusOK || json.Unmarshal(harbor.Body.Bytes(), &state) != nil || state.Current == nil || state.Current.ID != session.ID {
		t.Fatalf("continue from harbor: %d %s", harbor.Code, harbor.Body.String())
	}
	settled := testApplicationRequest(t, f.app.handler, "POST", auditUserHost, path, `{"width":800,"height":600,"commands":"","retired":true}`, f.cookies, headers)
	if settled.Code != http.StatusOK {
		t.Fatal(settled.Code, settled.Body.String())
	}
	if err := json.Unmarshal(settled.Body.Bytes(), &session); err != nil || session.Status != "returned" || session.FirstClear {
		t.Fatal(session, err)
	}
}

func TestBlueWhaleChecksLaunchTermsBeforeOpeningAVoyage(t *testing.T) {
	f := newGameWireFixture(t)
	admin := map[string]string{"Content-Type": "application/json", "Origin": "http://" + auditAdminHost, "Idempotency-Key": strings.Repeat("C", 22)}
	configured := testApplicationRequest(t, f.app.handler, "PATCH", auditAdminHost, "/admin/api/games/config", `{"expected_revision":"2","bluewhale":{"enabled":true,"price":"1"}}`, f.adminCookies, admin)
	if configured.Code != http.StatusOK {
		t.Fatalf("configure: %d %s", configured.Code, configured.Body.String())
	}
	headers := map[string]string{"Content-Type": "application/json", "Origin": "http://" + auditUserHost, "Idempotency-Key": strings.Repeat("S", 22)}
	const endpoint = "/api/games/bluewhale/sessions"
	for _, tc := range []struct {
		name, rules, body string
		status            int
		code              string
	}{
		{"pre-upgrade page", "", `{"mode":"express"}`, http.StatusConflict, "refresh_required"},
		{"stale engine", "?rules=2", `{"mode":"express","expected_price":"1"}`, http.StatusConflict, "refresh_required"},
		{"no quote or prior receipt", "?rules=3", `{"mode":"express"}`, http.StatusConflict, "refresh_required"},
		{"numeric quote", "?rules=3", `{"mode":"express","expected_price":1}`, http.StatusBadRequest, "invalid_request"},
		{"unspecified replacement segment", "?rules=3", `{"mode":"express","expected_price":"1","replace":{"id":"bw_AAAAAAAAAAAAAAAAAAAAAA"}}`, http.StatusBadRequest, "invalid_request"},
		{"higher price", "?rules=3", `{"mode":"express","expected_price":"0.999"}`, http.StatusConflict, "ticket_price_increased"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			res := testApplicationRequest(t, f.app.handler, "POST", auditUserHost, endpoint+tc.rules, tc.body, f.cookies, headers)
			if res.Code != tc.status || !strings.Contains(res.Body.String(), `"`+tc.code+`"`) {
				t.Fatalf("start: %d %s", res.Code, res.Body.String())
			}
		})
	}
	state := testApplicationRequest(t, f.app.handler, "GET", auditUserHost, "/api/games/bluewhale/state", "", f.cookies, nil)
	var harbor bluewhale.State
	if state.Code != http.StatusOK || json.Unmarshal(state.Body.Bytes(), &harbor) != nil || harbor.Current != nil {
		t.Fatalf("unexpected active game: %d %s", state.Code, state.Body.String())
	}
}

func TestBlueWhaleClaimsOnlyVerifiedHonors(t *testing.T) {
	f := newGameWireFixture(t)
	admin := map[string]string{"Content-Type": "application/json", "Origin": "http://" + auditAdminHost, "Idempotency-Key": strings.Repeat("C", 22)}
	configured := testApplicationRequest(t, f.app.handler, "PATCH", auditAdminHost, "/admin/api/games/config", `{"expected_revision":"2","bluewhale":{"enabled":true}}`, f.adminCookies, admin)
	if configured.Code != 200 {
		t.Fatalf("configure: %d %s", configured.Code, configured.Body.String())
	}
	tx, err := f.store.DB().BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if ok, err := continuity.ClaimEligibilityTx(t.Context(), tx, f.userID, continuity.GameOnboarding, "bluewhale:badge:bossrush_10", "v1", f.now, nil); err != nil || !ok {
		t.Fatal(ok, err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	headers := map[string]string{"Content-Type": "application/json", "Origin": "http://" + auditUserHost, "Idempotency-Key": strings.Repeat("B", 22)}
	claim := func(body string, code int, want string) {
		t.Helper()
		got := testApplicationRequest(t, f.app.handler, "POST", auditUserHost, "/api/games/bluewhale/badge-claims", body, f.cookies, headers)
		if got.Code != code {
			t.Fatalf("claim: %d %s", got.Code, got.Body.String())
		}
		if code == 200 {
			var v bluewhale.BadgeReceipt
			if json.Unmarshal(got.Body.Bytes(), &v) != nil || v.Badge != "bossrush_10" || v.DonationCredit != want {
				t.Fatal(v)
			}
		}
	}
	claim(`{"badge":"voyage_a20"}`, 409, "")
	claim(`{"badge":"bossrush_10","donation_credit":"99"}`, 400, "")
	const body = `{"badge":"bossrush_10"}`
	claim(body, 200, "10")
	claim(body, 200, "10")
	headers["Idempotency-Key"] = strings.Repeat("D", 22)
	claim(body, 200, "0")
	harbor := testApplicationRequest(t, f.app.handler, "GET", auditUserHost, "/api/games/bluewhale/state", "", f.cookies, nil)
	var state bluewhale.State
	if harbor.Code != 200 || json.Unmarshal(harbor.Body.Bytes(), &state) != nil || len(state.Progress.ClaimedBadges) != 1 || state.Progress.ClaimedBadges[0] != "bossrush_10" {
		t.Fatalf("claim not visible in harbor: %d %s", harbor.Code, harbor.Body.String())
	}

	account := func(route, payload string) []byte {
		t.Helper()
		hash := sha256.Sum256([]byte(f.cookies[0].Value))
		token, _, err := f.app.authRuntime.ElevationManager().IssueBound(f.userID, elevation.KindUser, hex.EncodeToString(hash[:]))
		if err != nil {
			t.Fatal(err)
		}
		r := testApplicationRequest(t, f.app.handler, "POST", auditUserHost, "/api/account/"+route, payload, f.cookies, map[string]string{"Content-Type": "application/json", "Origin": "http://" + auditUserHost, "X-Elevated-Token": token})
		if r.Code != 200 && r.Code != 204 {
			t.Fatal(route, r.Code, r.Body.String())
		}
		return r.Body.Bytes()
	}
	var doc lifecycle.ExportDocument
	if err := json.Unmarshal(account("export", ""), &doc); err != nil || len(doc.BlueWhale.Progress.ClaimedBadges) != 1 || doc.BlueWhale.Progress.ClaimedBadges[0] != "bossrush_10" {
		t.Fatal("exported honor", doc.BlueWhale.Progress, err)
	}
	account("delete", `{"confirm":"DELETE"}`)
	claim(body, 401, "")
	// Returning with the same Discord identity must not mint another reward.
	identity, err := f.app.authRuntime.IdentityContinuity().KeyForDiscord("root-caller")
	if err != nil {
		t.Fatal(err)
	}
	var count int
	if err := f.store.DB().QueryRow(`SELECT count(*) FROM identity_continuity_facts WHERE identity_key=? AND kind=? AND window_key='v1' AND expires_at IS NULL AND scope IN ('bluewhale:badge:bossrush_10','bluewhale:badge_claim:bossrush_10')`, identity[:], continuity.GameOnboarding).Scan(&count); err != nil || count != 2 {
		t.Fatal("earned and redeemed honors after closure", count, err)
	}
}
