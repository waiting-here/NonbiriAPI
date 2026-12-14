package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/auth"
	connectorcontract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/continuity"
	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/elevation"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
)

var managementDenialSubjects = [...]struct{ kind, discord string }{
	{"client_rules", "100000000000000200"},
	{"charity", "100000000000000201"},
	{"manual", "100000000000000202"},
}

// The opt-in management fixture changes only its private test database. Product
// routes create resources and donations; account deletion uses the coordinator.
func seedManagementBrowser(t *testing.T, f *imageBrowserFixture, now int64) map[string]any {
	t.Helper()
	seedPolicyHistoryBrowser(t, f, now)
	ctx := context.Background()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := f.store.DB().Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	var admin int64
	if err := f.store.DB().QueryRow(`SELECT id FROM users WHERE is_admin=1`).Scan(&admin); err != nil {
		t.Fatal(err)
	}
	const historyDiscord = "100000000000000101"
	old := f.seedUser(10, 1, admin, historyDiscord)
	oldRequest := seedAuditBrowserRequest(t, f, old.ID, "openai_chat_completions", "self", now-5, "198.51.100.81")
	oldID, _ := strconv.ParseInt(old.ID, 10, 64)
	oldBinding := sha256.Sum256([]byte(old.Cookie.Value))
	token, _, err := f.app.Load().authRuntime.ElevationManager().IssueBound(oldID, elevation.KindUser, fmt.Sprintf("%x", oldBinding))
	if err != nil {
		t.Fatal(err)
	}
	deleted := testApplicationRequest(t, f.app.Load().handler, http.MethodPost, f.cfg.UserHost, "/api/account/delete", `{"confirm":"DELETE"}`, []*http.Cookie{old.Cookie}, map[string]string{
		"Origin": "http://" + f.cfg.UserHost, "Content-Type": "application/json", "X-Elevated-Token": token})
	if deleted.Code != http.StatusNoContent {
		t.Fatalf("historical deletion: %d %s", deleted.Code, deleted.Body.String())
	}
	var historyID string
	if err := f.store.DB().QueryRow(`SELECT CAST(alert_id AS TEXT) FROM admin_account_deletions WHERE former_user_id=?`, oldID).Scan(&historyID); err != nil {
		t.Fatal(err)
	}
	current := f.seedUser(11, 1, admin, historyDiscord)
	// This returning player earned an honor before manual redemption existed.
	currentID, err := strconv.ParseInt(current.ID, 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	tx, err := f.store.DB().BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if ok, err := continuity.ClaimEligibilityTx(ctx, tx, currentID, continuity.GameOnboarding, "bluewhale:badge:bossrush_10", "v1", now, nil); err != nil || !ok {
		tx.Rollback()
		t.Fatal("seed Blue Whale honor", ok, err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	disposable := f.seedUser(15, 1, admin, "100000000000000301")
	traineeTarget := f.seedUser(16, 4, admin)
	requests := []string{oldRequest}
	for i, ip := range []string{"198.51.100.82", "198.51.100.83"} {
		requests = append(requests, seedAuditBrowserRequest(t, f, current.ID, "openai_chat_completions", "self", now+int64(i), ip))
	}
	for i, subject := range managementDenialSubjects {
		user := f.seedUser(12+i, 1, admin, subject.discord)
		manual := "Synthetic manual reason <em>kept as text</em>"
		exec(`UPDATE users SET is_banned=1,banned_until=NULL,banned_reason=?,lang='en' WHERE id=?`, manual, user.ID)
		if subject.kind == "client_rules" {
			tx, err := f.store.DB().BeginTx(ctx, nil)
			if err != nil {
				t.Fatal(err)
			}
			err = observability.PutAutomaticReasonTx(ctx, tx, "user_ban", user.ID, observability.AutomaticReason{
				Kind: "client_rules", SchemaVersion: 1, Params: json.RawMessage(`{}`), ManualText: manual,
				Rules: []observability.ReasonRuleLabel{{RuleID: "synthetic-rule", Revision: 1, Name: "Synthetic client rule"}},
			})
			if err == nil {
				err = tx.Commit()
			} else {
				_ = tx.Rollback()
			}
			if err != nil {
				t.Fatal(err)
			}
		} else if subject.kind == "charity" {
			id, err := db.GenerateOpaqueID("abc_")
			if err != nil {
				t.Fatal(err)
			}
			exec(`INSERT INTO abuse_cases(id,user_id,kind,reason_code,started_at,state,result) VALUES(?,?,'ban','charity_rpm',?,'active','applied')`, id, user.ID, now)
		}
	}
	exec(`UPDATE site_config SET value='1' WHERE key IN ('donation_accept_enabled','charity_enabled')`)
	channel, err := db.GenerateOpaqueID("mch_")
	if err != nil {
		t.Fatal(err)
	}
	appFixtureMainstreamChannel(t, f.store, channel, "Browser service", f.upstream.URL+"/v1", connectorcontract.TypeOpenAICompatible, now)
	owner := f.users[0].Cookie
	geminiChannel, err := db.GenerateOpaqueID("mch_")
	if err != nil {
		t.Fatal(err)
	}
	appFixtureMainstreamChannel(t, f.store, geminiChannel, "Gemini discovery sample", f.upstream.URL+"/v1beta", connectorcontract.TypeGoogleGemini, now)
	geminiEndpoint := f.call("POST", "/api/endpoints", map[string]any{"source": "mainstream", "channel_id": geminiChannel, "note": "Gemini discovery sample", "enabled": true}, owner, false)["id"].(string)
	geminiKey := f.call("POST", "/api/endpoints/"+geminiEndpoint+"/keys", map[string]any{"secret": imageFixtureSecret, "note": "Gemini sample key", "enabled": true, "force_store_false": false, "ownership_confirmed": true}, owner, false)["id"].(string)
	endpoint := f.call("POST", "/api/endpoints", map[string]any{"source": "mainstream", "channel_id": channel, "note": "Browser service", "enabled": true}, owner, false)["id"].(string)
	var discoveryKey string
	donate := func(secret, description string) map[string]any {
		key := f.call("POST", "/api/endpoints/"+endpoint+"/keys", map[string]any{"secret": secret, "note": "Browser credential", "enabled": true, "force_store_false": false, "ownership_confirmed": true}, owner, false)["id"].(string)
		if secret == "synthetic-auto-donation" {
			discoveryKey = key
		}
		return f.call("POST", "/api/donations", map[string]any{"description": description, "discord_public_thanks": false, "ownership_authorized": true, "keys": []map[string]any{appFixtureSharedCatalog(t, f.store, key, nil, now)}}, owner, false)
	}
	automatic := donate("synthetic-auto-donation", "Automatically approved browser donation")
	multiline := donate("synthetic-multiline-review", "Multiline approval fixture")
	multilineKey := multiline["keys"].([]any)[0].(map[string]any)["id"]
	f.call("POST", "/admin/api/donations/"+multiline["id"].(string)+"/review", map[string]any{
		"decision": "approve", "expected_revision": multiline["revision"], "reason": "First approval line\nSecond approval line",
		"key_settings": []map[string]any{{"donation_key_id": multilineKey, "enabled": true, "price_limit": nil, "calls_limit": nil, "tokens_limit": nil, "token_reserve": 0, "safe_note": "", "expires_at": nil}},
	}, f.adminCookie, true)
	prior := donate("synthetic-reviewed-donation", "Initial review source")
	f.call("POST", "/admin/api/donations/"+prior["id"].(string)+"/review", map[string]any{"decision": "force_reject", "expected_revision": prior["revision"], "reason": "Synthetic credential review required"}, f.adminCookie, true)
	pending := donate("synthetic-reviewed-donation", "Browser donation awaiting credential review")
	model := f.call("POST", "/admin/api/charity-models", map[string]any{
		"provider": "browser", "model": "management", "enabled": true, "is_mainstream": true, "flatten_tool_calls": false,
		"pricing":  map[string]any{"mode": "per_request", "user_price": "0", "donor_reward": "0"},
		"discount": map[string]any{"enabled": false, "percent": 100, "start_at": nil, "end_at": nil},
	}, f.adminCookie, true)
	bindings := seedBindingManagementBrowser(t, f, now)
	customBindings := seedCustomBindingManagementBrowser(t, f, now)
	backoff := seedAutomaticBackoffBrowser(t, f, now, channel)
	resourceHealth := seedResourceHealthBrowser(t, f, now, channel)
	recurring := seedRecurringDiscountBrowser(t, f, now, channel)
	modelQuotas := seedModelQuotaBrowser(t, f, now, channel)
	exportUserID, err := strconv.ParseInt(f.users[0].ID, 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	exportBinding := sha256.Sum256([]byte(owner.Value))
	exportToken, _, err := f.app.Load().authRuntime.ElevationManager().IssueBound(exportUserID, elevation.KindUser, fmt.Sprintf("%x", exportBinding))
	if err != nil {
		t.Fatal(err)
	}
	return map[string]any{"recurring_discount": recurring, "automatic_backoff_donation_id": backoff["donation_id"], "automatic_backoff_key_ids": backoff["key_ids"], "automatic_backoff_model_id": backoff["model_id"], "binding_donation_id": bindings["donation_id"], "binding_key_ids": bindings["key_ids"], "binding_model_ids": bindings["model_ids"], "binding_channel_id": bindings["channel_id"], "old_user_id": old.ID, "current_user": current, "history_discord_id": historyDiscord, "history_record_id": historyID, "request_ids": requests,
		"account_export":               map[string]any{"user_id": f.users[0].ID, "elevated_token": exportToken},
		"model_quotas":                 modelQuotas,
		"custom_binding_donation_id":   customBindings["donation_id"],
		"custom_binding_channel_id":    customBindings["channel_id"],
		"custom_binding_key_ids":       customBindings["key_ids"],
		"custom_binding_model_ids":     customBindings["model_ids"],
		"resource_health":              resourceHealth,
		"multiline_review_donation_id": multiline["id"],
		"gemini_endpoint_id":           geminiEndpoint, "gemini_key_id": geminiKey,
		"discovery_key_id":   discoveryKey,
		"disposable_user_id": disposable.ID,
		"trainee_target_id":  traineeTarget.ID,
		"channel_id":         channel, "endpoint_id": endpoint, "automatic_donation_id": automatic["id"], "pending_donation_id": pending["id"], "charity_model_id": model["id"]}
}

// The external verification result is seeded when the browser needs it, so each
// denial has its normal five-minute lifetime regardless of suite order.
func writeManagementDenialGrants(w http.ResponseWriter, r *http.Request, f *imageBrowserFixture) {
	now := time.Now().Unix()
	cookies := map[string]*http.Cookie{}
	for i, subject := range managementDenialSubjects {
		token := base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{byte(130 + i)}, 32))
		digest := sha256.Sum256([]byte(token))
		_, err := f.store.DB().ExecContext(r.Context(), `INSERT INTO auth_denial_grants(token_hash,discord_id,cursor_domain,created_at,expires_at)
			VALUES(?,?,?,?,?) ON CONFLICT(token_hash) DO UPDATE SET created_at=excluded.created_at,expires_at=excluded.expires_at`,
			digest[:], subject.discord, bytes.Repeat([]byte{byte(140 + i)}, 32), now, now+300)
		if err != nil {
			http.Error(w, "fixture grant failed", http.StatusInternalServerError)
			return
		}
		cookies[subject.kind] = &http.Cookie{Name: auth.DenialCookieName, Value: token, Path: "/api/auth"}
	}
	writeImageFixtureJSON(w, cookies)
}

func seedPolicyHistoryBrowser(t *testing.T, f *imageBrowserFixture, now int64) {
	t.Helper()
	tx, err := f.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for range 181 {
		for _, kind := range []string{"runs", "audits"} {
			id, err := db.GenerateOpaqueID("op_")
			if err != nil {
				t.Fatal(err)
			}
			if kind == "runs" {
				_, err = tx.Exec(`INSERT INTO inactivity_runs(id,user_id,policy_revision,activity_epoch,due_slot,action,general_milli,game_milli,created_at,deidentify_at,retain_until) VALUES(?,NULL,1,0,?,'decay','0','0',?,?,?)`, id, now, now, now+90*86400, now+400*86400)
			} else {
				_, err = tx.Exec(`INSERT INTO inactivity_audits(id,actor_user_id,action,policy_revision,details_json,created_at,deidentify_at,retain_until) VALUES(?,NULL,'preview',1,'{"count":0}',?,?,?)`, id, now, now+90*86400, now+400*86400)
			}
			if err != nil {
				t.Fatal(err)
			}
		}
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func seedBindingManagementBrowser(t *testing.T, f *imageBrowserFixture, now int64) map[string]any {
	t.Helper()
	return seedBindingSourceBrowser(t, f, now, false)
}

func seedCustomBindingManagementBrowser(t *testing.T, f *imageBrowserFixture, now int64) map[string]any {
	t.Helper()
	return seedBindingSourceBrowser(t, f, now, true)
}

func seedBindingSourceBrowser(t *testing.T, f *imageBrowserFixture, now int64, custom bool) map[string]any {
	t.Helper()
	name, provider, path, secretPrefix, description := "Binding browser service", "binding-browser", "/v1", "synthetic-binding-donation-", "Binding preset browser donation"
	if custom {
		name, provider, path, secretPrefix = "Custom preset browser service", "custom-preset-browser", "/custom-v1", "synthetic-custom-binding-"
		description = "Custom preset browser donation"
	}
	channel, err := db.GenerateOpaqueID("mch_")
	if err != nil {
		t.Fatal(err)
	}
	appFixtureMainstreamChannel(t, f.store, channel, name, f.upstream.URL+path, connectorcontract.TypeOpenAICompatible, now)
	owner := f.users[0].Cookie
	input := map[string]any{"source": "mainstream", "channel_id": channel, "note": name, "enabled": true}
	if custom {
		input = map[string]any{"source": "custom", "connector_type": "openai-compatible", "base_url": f.upstream.URL + path, "note": name, "enabled": true}
	}
	endpoint := f.call("POST", "/api/endpoints", input, owner, false)["id"].(string)
	physical := []string{}
	donationKeys := []map[string]any{}
	for i := range 3 {
		key := f.call("POST", "/api/endpoints/"+endpoint+"/keys", map[string]any{"secret": fmt.Sprint(secretPrefix, i), "note": fmt.Sprint("Binding credential ", i+1), "enabled": true, "force_store_false": false, "ownership_confirmed": true}, owner, false)["id"].(string)
		physical = append(physical, key)
		models := []string{}
		for j := range 6 {
			if i == 1 && j == 3 {
				continue
			}
			models = append(models, fmt.Sprint("binding-up-", j))
		}
		donationKeys = append(donationKeys, appFixtureSharedCatalog(t, f.store, key, models, now))
	}
	donation := f.call("POST", "/api/donations", map[string]any{"description": description, "discord_public_thanks": false, "ownership_authorized": true, "keys": donationKeys}, owner, false)
	did := donation["id"].(string)
	keyIDs := []string{}
	for _, key := range physical {
		var id string
		if err := f.store.DB().QueryRow(`SELECT CAST(id AS TEXT) FROM donation_keys WHERE donation_id=? AND endpoint_key_id=?`, did, key).Scan(&id); err != nil {
			t.Fatal(err)
		}
		label := "Binding browser key "
		if custom {
			label = "Custom preset browser key "
		}
		if _, err := f.store.DB().Exec(`UPDATE donation_keys SET safe_note=? WHERE id=?`, fmt.Sprint(label, len(keyIDs)+1), id); err != nil {
			t.Fatal(err)
		}
		keyIDs = append(keyIDs, id)
	}
	if custom && donation["status"] == "pending" {
		detail := f.call("GET", "/admin/api/donations/"+did, nil, f.adminCookie, true)
		settings := []map[string]any{}
		for _, value := range detail["keys"].([]any) {
			key := value.(map[string]any)
			setting := map[string]any{"donation_key_id": key["id"], "price_limit": nil, "calls_limit": nil, "tokens_limit": nil, "token_reserve": 0, "enabled": true, "safe_note": key["safe_note"], "expires_at": nil}
			if review := key["review"].(map[string]any); review["required"] == true {
				setting["expected_review_revision"] = review["revision"]
			}
			settings = append(settings, setting)
		}
		f.call("POST", "/admin/api/donations/"+did+"/review", map[string]any{"decision": "approve", "expected_revision": detail["revision"], "reason": "Synthetic custom source approval", "key_settings": settings}, f.adminCookie, true)
	}
	modelIDs := []string{}
	for i := range 6 {
		model := f.call("POST", "/admin/api/charity-models", map[string]any{"provider": provider, "model": fmt.Sprint("target-", i), "enabled": true, "is_mainstream": i < 5, "flatten_tool_calls": false, "pricing": map[string]any{"mode": "per_request", "user_price": "0", "donor_reward": "0"}, "discount": map[string]any{"enabled": false, "percent": 100, "start_at": nil, "end_at": nil}}, f.adminCookie, true)
		modelIDs = append(modelIDs, model["id"].(string))
	}
	f.call("POST", "/admin/api/charity-models/"+modelIDs[0]+"/bindings/batch-receipt", map[string]any{"expected_binding_revision": "0", "selections": []map[string]any{{"donation_key_id": keyIDs[0], "upstream_model_id": "binding-up-0"}}}, f.adminCookie, true)
	return map[string]any{"channel_id": channel, "donation_id": did, "key_ids": keyIDs, "model_ids": modelIDs}
}
