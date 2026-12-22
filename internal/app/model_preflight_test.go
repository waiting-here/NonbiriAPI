package app

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/auth"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/modeltype"
)

func TestModelPreflightChecksTheOperationWithoutChangingTheDeclaration(t *testing.T) {
	f := newEmbeddingHTTPFixture(t)
	const token = "preflight_multiple_operations_1234567890"
	digest := sha256.Sum256([]byte(token))
	now := time.Now().Unix()
	f.exec(t, `INSERT INTO sessions(token_hash,user_id,last_seen_at,expires_at,absolute_expires_at,created_at,cred_gen) VALUES(?,?,?,?,?,?,?)`, fmt.Sprintf("%x", digest), f.userID, now, now+3600, now+3600, now, "preflight-operations")
	cookies := []*http.Cookie{{Name: auth.UserSessionCookieName, Value: token}}
	types := modeltype.Set{contract.OperationChatCompletions, contract.OperationEmbeddings, contract.OperationResponses}
	f.exec(t, "UPDATE models SET model_types=?", types)
	f.exec(t, "UPDATE charity_models SET model_types=?", types)
	chat, _ := contract.ParseNativeServices([]contract.NativeService{contract.NativeServiceChatCompletions})
	vector, _ := contract.ParseNativeServices([]contract.NativeService{contract.NativeServiceEmbeddings})
	f.exec(t, "UPDATE charity_binding_targets SET native_service_mask=?", chat.Mask()|vector.Mask())
	var expectedMinimum *int
	autoIgnore := false
	check := func(model string, want modeltype.Set) {
		t.Helper()
		for _, op := range append(types.Clone(), "") {
			query := "/api/model-preflight?model=" + url.QueryEscape(model)
			if op != "" {
				query += "&model_type=" + string(op)
			}
			rec := testApplicationRequest(t, f.app.handler, http.MethodGet, auditUserHost, query, "", cookies, nil)
			var out modelPreflightResponse
			if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
				t.Fatalf("preflight %s status %d", query, rec.Code)
			}
			if (expectedMinimum == nil) != (out.ChatMinimumChars == nil) || expectedMinimum != nil && *expectedMinimum != *out.ChatMinimumChars {
				t.Fatalf("unexpected minimum for %s: got %v, want %v", model, out.ChatMinimumChars, expectedMinimum)
			}
			if out.AutoIgnoreUnsupportedParameters != autoIgnore {
				t.Fatalf("preflight %q returned optional sampling flag %v", model, out.AutoIgnoreUnsupportedParameters)
			}
			available := op == "" && len(want) > 0 || slices.Contains(want, op)
			if !out.RequestedTypeSupported || !slices.Equal(out.ModelTypes, types) || !slices.Equal(out.UsableTypes, want) || out.CurrentlyAvailable != available || (out.Availability == "available") != available {
				t.Fatalf("preflight %q %q: types=%v usable=%v available=%v reason=%s", model, op, out.ModelTypes, out.UsableTypes, out.CurrentlyAvailable, out.Availability)
			}
		}
	}
	// A chat binding also offers the supported Responses conversion.
	const own = "provider/self"
	f.exec(t, "UPDATE model_binding_targets SET native_service_mask=?", chat.Mask())
	check(own, modeltype.Default())
	f.exec(t, "UPDATE models SET auto_ignore_unsupported_parameters=1")
	autoIgnore = true
	f.exec(t, "UPDATE model_binding_targets SET native_service_mask=?", vector.Mask())
	check(own, modeltype.Set{contract.OperationEmbeddings})
	const public = "[公益]provider/per_request"
	f.exec(t, "UPDATE charity_models SET auto_ignore_unsupported_parameters=1")
	for _, n := range []int{20, 21, 0, 1 << 20} {
		f.exec(t, "UPDATE site_config SET value=? WHERE key='charity_min_chars'", fmt.Sprint(n))
		expectedMinimum = &n
		check(public, types)
	}
	f.exec(t, "DELETE FROM site_config WHERE key='charity_min_chars'")
	expectedMinimum = nil
	autoIgnore = false
	f.exec(t, "UPDATE charity_models SET auto_ignore_unsupported_parameters=0")
	f.exec(t, "UPDATE donation_uses SET enabled=0,revision=revision+1 WHERE native_service_bit=?", chat.Mask())
	check(public, modeltype.Set{contract.OperationEmbeddings})
	f.exec(t, "UPDATE donation_uses SET enabled=0,revision=revision+1 WHERE native_service_bit=?", vector.Mask())
	check(public, modeltype.Set{})
	f.exec(t, "UPDATE donation_uses SET enabled=1,revision=revision+1 WHERE native_service_bit=?", chat.Mask())
	check(public, modeltype.Default())
	f.exec(t, "UPDATE donation_uses SET enabled=1,revision=revision+1 WHERE native_service_bit=?", vector.Mask())
	check(public, types)
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.upstreamRequests) != 0 {
		t.Fatal("preflight called the provider")
	}
}

func TestModelPreflightEvaluatesCharityAndPersonalReadiness(t *testing.T) {
	f := newEmbeddingHTTPFixture(t)
	const sessionToken = "model_preflight_session_01234567890123456789"
	digest := sha256.Sum256([]byte(sessionToken))
	now := time.Now().Unix()
	f.exec(t, `INSERT INTO sessions(token_hash,user_id,last_seen_at,expires_at,absolute_expires_at,created_at,cred_gen) VALUES(?,?,?,?,?,?,?)`,
		fmt.Sprintf("%x", digest), f.userID, now, now+3600, now+3600, now, "preflight-session")
	cookies := []*http.Cookie{{Name: auth.UserSessionCookieName, Value: sessionToken}}

	getPreflight := func(query string, wantStatus int) modelPreflightResponse {
		t.Helper()
		rec := testApplicationRequest(t, f.app.handler, http.MethodGet, auditUserHost, "/api/model-preflight?"+query, "", cookies, nil)
		if rec.Code != wantStatus {
			t.Fatalf("GET /api/model-preflight?%s status=%d want=%d body=%s", query, rec.Code, wantStatus, rec.Body.String())
		}
		var out modelPreflightResponse
		if wantStatus == http.StatusOK {
			if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
				t.Fatalf("decode preflight: %v body=%s", err, rec.Body.String())
			}
		}
		return out
	}

	// Reject unknown or missing parameters.
	_ = getPreflight("", http.StatusBadRequest)
	_ = getPreflight("model=provider/self&extra=1", http.StatusBadRequest)
	_ = getPreflight("model=provider/self&model_type=unknown", http.StatusBadRequest)

	// Personal model with active binding and active caller key.
	own := getPreflight("model="+url.QueryEscape("provider/self")+"&model_type=chat_completions", http.StatusOK)
	if own.Scope != "personal" || !own.Found || !own.HasCallerKey || own.CallerKeyDisplay == "" ||
		!own.CurrentlyAvailable || own.Availability != "available" || own.PersonalModelID == "" || !own.RequestedTypeSupported {
		t.Fatalf("unexpected personal preflight: %+v", own)
	}

	// Unsupported model_type is surfaced without failing the request.
	ownImages := getPreflight("model="+url.QueryEscape("provider/self")+"&model_type=images_generations", http.StatusOK)
	if !ownImages.Found || ownImages.RequestedTypeSupported || ownImages.CurrentlyAvailable {
		t.Fatalf("expected images unsupported on chat+embeddings model: %+v", ownImages)
	}

	// Unbound personal model reports unbound + personal_model_id.
	unboundID := f.exec(t, `INSERT INTO models(user_id,provider,model,full_name,route_strategy,silent_retry,flatten_tool_calls,revision,binding_revision,model_types,created_at,updated_at) VALUES(?,'provider','empty','provider/empty','ordered',0,1,1,0,1,?,?)`, f.userID, now, now)
	unbound := getPreflight("model="+url.QueryEscape("provider/empty"), http.StatusOK)
	if !unbound.Found || unbound.CurrentlyAvailable || unbound.Availability != "unbound" || unbound.PersonalModelID != fmt.Sprintf("%d", unboundID) {
		t.Fatalf("unexpected unbound personal preflight: %+v", unbound)
	}

	// Charity per-request model (3000 milli * 80% discount = 2400 milli).
	charity := getPreflight("model="+url.QueryEscape("[公益]provider/per_request"), http.StatusOK)
	if charity.Scope != "charity" || !charity.Found || !charity.LevelAllowed || !charity.BalanceSufficient ||
		charity.RequiredMilli != 2400 || !charity.CurrentlyAvailable || charity.Availability != "available" {
		t.Fatalf("unexpected charity preflight: %+v", charity)
	}

	// Level denial when model requires L5 only (mask 16) and user is L1.
	f.exec(t, `UPDATE charity_model_access SET allowed_level_mask=16 WHERE model_id=(SELECT id FROM charity_models WHERE full_name='[公益]provider/per_request')`)
	denied := getPreflight("model="+url.QueryEscape("[公益]provider/per_request"), http.StatusOK)
	if denied.LevelAllowed || denied.CurrentlyAvailable || denied.Availability != "level_denied" || len(denied.AllowedLevels) != 1 || denied.AllowedLevels[0] != 5 {
		t.Fatalf("unexpected level-denied preflight: %+v", denied)
	}
	f.exec(t, `UPDATE charity_model_access SET allowed_level_mask=31 WHERE model_id=(SELECT id FROM charity_models WHERE full_name='[公益]provider/per_request')`)

	// Zero balance triggers balance_sufficient=false while remaining strictly read-only.
	f.exec(t, `UPDATE credit_accounts SET balance_sign=0, balance_mag=zeroblob(16) WHERE kind='user' AND user_id=? AND asset_type='general'`, f.userID)
	lowBal := getPreflight("model="+url.QueryEscape("[公益]provider/per_request"), http.StatusOK)
	if lowBal.BalanceSufficient || lowBal.RequiredMilli != 2400 {
		t.Fatalf("expected insufficient balance preflight: %+v", lowBal)
	}

	// Revoked caller key surfaces has_caller_key=false.
	f.exec(t, `UPDATE caller_keys SET generation=generation+1, key_hash=NULL, display_head='', display_tail='', key_created_at=NULL WHERE user_id=?`, f.userID)
	noKey := getPreflight("model="+url.QueryEscape("[公益]provider/per_token"), http.StatusOK)
	if noKey.HasCallerKey || noKey.CallerKeyDisplay != "" || noKey.RequiredMilli != 100 {
		t.Fatalf("expected missing caller key preflight: %+v", noKey)
	}

	f.exec(t, `DELETE FROM charity_model_token_reserves WHERE model_id=(SELECT id FROM charity_models WHERE full_name='[公益]provider/per_token')`)
	f.exec(t, `DELETE FROM site_config WHERE key='charity_token_reserve_milli'`)
	unpriced := getPreflight("model="+url.QueryEscape("[公益]provider/per_token"), http.StatusOK)
	if !unpriced.ModelEnabled || unpriced.CurrentlyAvailable || unpriced.BalanceSufficient || unpriced.Availability != "reserve_unconfigured" {
		t.Fatalf("unexpected admission without a reserve: %+v", unpriced)
	}

	// Unknown model returns found=false cleanly.
	missing := getPreflight("model="+url.QueryEscape("[公益]provider/missing"), http.StatusOK)
	if missing.Found || missing.Availability != "not_found" || missing.ModelTypes == nil {
		t.Fatalf("expected missing charity model preflight: %+v", missing)
	}

	f.mu.Lock()
	upstreamHits := len(f.upstreamRequests)
	f.mu.Unlock()
	if upstreamHits != 0 {
		t.Fatalf("read-only preflight triggered %d upstream HTTP requests", upstreamHits)
	}
}
