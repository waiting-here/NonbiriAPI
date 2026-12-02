package app

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/auth"
)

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
	if !ownImages.Found || ownImages.RequestedTypeSupported {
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
