package donation

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/idempotency"
)

func TestManagedKeyReplayKeepsStoredSnapshotAfterLaterEdit(t *testing.T) {
	for _, initialFull := range []bool{false, true} {
		t.Run(fmt.Sprintf("initialFull=%t", initialFull), func(t *testing.T) {
			e := newDonationTestEnv(t)
			e.seedUser(t, "", nil, true)
			five := int64(5)
			actor := e.seedUser(t, "receipt-maintainer", &five, false)
			owner := e.seedUser(t, "receipt-donor", nil, false)
			_, first := e.seedEndpointKey(t, owner, 'A')
			_, second := e.seedEndpointKey(t, owner, 'B')
			d := approvedResetDonation(t, e, owner, first, second)
			target := d.Keys[1].ID
			p := authz.DefaultStewardPermissions(5)
			p.DonationScope = authz.DonationScopeFull
			p.Permissions["donations.read_all"] = initialFull
			writeDonationPolicy(t, e, actor, p)
			api := httpAPI{service: e.service}
			ctx := authz.WithStewardPermission(t.Context(), "donations.manage_keys")
			path := fmt.Sprintf("/api/steward/donations/%s/keys/%s", d.ID, target)
			patch := func(key, body string) *httptest.ResponseRecorder {
				r := httptest.NewRequestWithContext(ctx, http.MethodPatch, path, strings.NewReader(body))
				r.SetPathValue("id", d.ID)
				r.SetPathValue("keyId", target)
				r.Header.Set("Idempotency-Key", strings.Repeat(key, 22))
				w := httptest.NewRecorder()
				api.manageKeySteward(w, r, UserPrincipal{UserID: actor})
				return w
			}
			const original = `{"expected_revision":"2","expected_key_limits_revision":"1","safe_note":"first note","calls_limit":"37","input_tokens_limit":"9007199254740993","input_token_reserve":"1","output_token_reserve":"0","max_rpm":12}`
			const later = `{"expected_revision":"3","expected_key_limits_revision":"2","safe_note":"later note","calls_limit":null,"input_tokens_limit":null,"max_rpm":0}`
			saved := patch("1", original)
			followup := patch("2", later)
			if saved.Code != 200 || followup.Code != 200 {
				t.Fatal(saved.Code, saved.Body, followup.Code, followup.Body)
			}
			if initialFull {
				var v StewardDonation
				if json.Unmarshal(saved.Body.Bytes(), &v) != nil || len(v.Keys) != 2 || v.Owner == nil {
					t.Fatal("initial full receipt", saved.Body)
				}
			} else {
				var v ManagedKeyReceipt
				if json.Unmarshal(saved.Body.Bytes(), &v) != nil || v.KeyID != target || v.Key.EndpointKeyID != nil || bytes.Contains(saved.Body.Bytes(), []byte("receipt-donor")) {
					t.Fatal("initial narrow receipt", saved.Body)
				}
			}
			if same := patch("1", original); same.Code != 200 || !bytes.Equal(saved.Body.Bytes(), same.Body.Bytes()) {
				t.Fatal("unchanged authority replay", same.Code, same.Body)
			}
			p.Permissions["donations.read_all"] = !initialFull
			writeDonationPolicy(t, e, actor, p)
			hash, err := idempotency.KeyHash(strings.Repeat("1", 22))
			if err != nil {
				t.Fatal(err)
			}
			storedBody := bytes.Clone(saved.Body.Bytes())
			type ledger struct {
				Changes, ReviewRows, Operations, Entries, Created, Expires int64
				HTTP                                                       int
			}
			state := func() ledger {
				var v ledger
				var raw []byte
				err := e.store.DB().QueryRow(`SELECT total_changes(),(SELECT COUNT(*) FROM donation_reviews),(SELECT COUNT(*) FROM credit_operations),(SELECT COUNT(*) FROM credit_entries),created_at,expires_at,http_status,response_body FROM idempotency_records WHERE scope='control_mutation' AND key_hash=? AND state='completed'`, hash[:]).Scan(&v.Changes, &v.ReviewRows, &v.Operations, &v.Entries, &v.Created, &v.Expires, &v.HTTP, &raw)
				if err != nil || !bytes.Equal(raw, storedBody) || v.HTTP != 200 || v.Expires-v.Created != 86400 {
					t.Fatal("stored receipt changed", v, err)
				}
				return v
			}
			before := state()
			replayed := patch("1", original)
			want := fmt.Sprintf(`{"receipt_kind":"key_management_result","donation_id":%q,"key_id":%q,"donation_revision":"3","result":{"safe_note":"first note","input_token_reserve":"1","output_token_reserve":"0","limits":{"calls":"37","input_tokens":"9007199254740993"},"max_rpm":12,"key_limits_revision":"2"}}`, d.ID, target)
			var got, expected map[string]any
			if err := json.Unmarshal([]byte(want), &expected); err != nil {
				t.Fatal(err)
			}
			if replayed.Code != 200 || json.Unmarshal(replayed.Body.Bytes(), &got) != nil || !reflect.DeepEqual(got, expected) || before != state() {
				t.Fatal("cross-permission receipt", replayed.Code, replayed.Body)
			}
			current := httptest.NewRecorder()
			if initialFull {
				r := httptest.NewRequestWithContext(ctx, http.MethodGet, path, nil)
				r.SetPathValue("id", d.ID)
				r.SetPathValue("keyId", target)
				api.keySteward(current, r, UserPrincipal{UserID: actor})
				var v ManagedKeySummary
				if current.Code != 200 || json.Unmarshal(current.Body.Bytes(), &v) != nil || v.DonationRevision != "4" || v.SafeNote != "later note" || v.MaxRPM == nil || *v.MaxRPM != 0 || v.Limits.Calls != nil || v.EndpointKeyID != nil {
					t.Fatal("current narrow detail", current.Code, current.Body)
				}
			} else {
				readCtx := authz.WithStewardPermission(t.Context(), "donations.read_all")
				r := httptest.NewRequestWithContext(readCtx, http.MethodGet, "/api/steward/donations/"+d.ID, nil)
				r.SetPathValue("id", d.ID)
				api.getSteward(current, r, UserPrincipal{UserID: actor})
				var v StewardDonation
				if current.Code != 200 || json.Unmarshal(current.Body.Bytes(), &v) != nil || v.Revision != "4" || len(v.Keys) != 2 || v.Keys[1].SafeNote != "later note" || v.Keys[1].MaxRPM == nil || *v.Keys[1].MaxRPM != 0 || v.Keys[1].Limits.Calls != nil || v.CanForceReject {
					t.Fatal("current full detail", current.Code, current.Body)
				}
			}
			// Seed a sparse historical snapshot without changing its original expiry.
			// A completed row cannot be updated by the application.
			var archived map[string]any
			if err := json.Unmarshal(storedBody, &archived); err != nil {
				t.Fatal(err)
			}
			var recordedKey map[string]any
			if initialFull {
				delete(archived, "revision")
				recordedKey = archived["keys"].([]any)[1].(map[string]any)
			} else {
				delete(archived, "donation_revision")
				recordedKey = archived["key"].(map[string]any)
				delete(recordedKey, "donation_revision")
			}
			delete(recordedKey, "max_rpm")
			delete(recordedKey, "key_limits_revision")
			delete(recordedKey, "input_token_reserve")
			delete(recordedKey, "output_token_reserve")
			recordedKey["safe_note"] = ""
			recordedKey["limits"] = map[string]any{"calls": nil}
			storedBody, err = json.Marshal(archived)
			if err != nil {
				t.Fatal(err)
			}
			_, err = e.store.DB().Exec(`INSERT OR REPLACE INTO idempotency_records(scope,actor_scope_hash,key_hash,request_hash,state,http_status,response_body,created_at,expires_at) SELECT scope,actor_scope_hash,key_hash,request_hash,state,http_status,?,created_at,expires_at FROM idempotency_records WHERE scope='control_mutation' AND key_hash=?`, storedBody, hash[:])
			if err != nil {
				t.Fatal(err)
			}
			sparseBefore := state()
			e.clock.Store(sparseBefore.Expires - 1)
			sparse := patch("1", original)
			want = fmt.Sprintf(`{"receipt_kind":"key_management_result","donation_id":%q,"key_id":%q,"result":{"safe_note":"","limits":{"calls":null}}}`, d.ID, target)
			got, expected = nil, nil
			if sparse.Code != 200 || json.Unmarshal(sparse.Body.Bytes(), &got) != nil || json.Unmarshal([]byte(want), &expected) != nil || !reflect.DeepEqual(got, expected) || sparseBefore != state() {
				t.Fatal("sparse original snapshot", sparse.Code, sparse.Body)
			}
			p.Permissions["donations.manage_keys"] = false
			writeDonationPolicy(t, e, actor, p)
			deniedBefore := state()
			if denied := patch("1", original); denied.Code != 403 || deniedBefore != state() {
				t.Fatal("revoked action", denied.Code, denied.Body)
			}
			p.Permissions["donations.manage_keys"] = true
			writeDonationPolicy(t, e, actor, p)
			e.clock.Store(sparseBefore.Expires)
			if expired := patch("1", original); expired.Code != http.StatusConflict {
				t.Fatal("expired key replayed the old success", expired.Code, expired.Body)
			}
			var revision int64
			if err := e.store.DB().QueryRow("SELECT revision FROM donations WHERE id=?", d.ID).Scan(&revision); err != nil || revision != 4 {
				t.Fatal("expiry executed a stale decision", revision, err)
			}

		})
	}
}

func TestKeyManagementResultRequiresRecordedTarget(t *testing.T) {
	for _, body := range []string{
		`{"id":"1","keys":[{"id":"4","safe_note":"another key"}]}`,
		`{"id":"9","keys":[{"id":"2"}]}`,
		`{"donation_id":"1","key_id":"2","key":{"id":"4"}}`,
		`{"id":"1","keys":[{"id":"2"},{"id":"2"}]}`,
	} {
		decision := idempotency.Decision{ResponseBody: []byte(body)}
		if _, err := replayKeyManagementResult(decision, 1, 2, []byte(`{"safe_note":"note"}`)); !errors.Is(err, ErrInvariant) {
			t.Fatalf("unproven target accepted: %s, %v", body, err)
		}
	}
}

func TestRejectedReviewReceiptPreservesDecisionKeysAndNarrowsScope(t *testing.T) {
	for _, initialScope := range []authz.DonationScope{authz.DonationScopeStandard, authz.DonationScopeFull} {
		t.Run(string(initialScope), func(t *testing.T) {
			e := newDonationTestEnv(t)
			e.seedUser(t, "", nil, true)
			five := int64(5)
			actor := e.seedUser(t, "decision-reviewer", &five, false)
			owner := e.seedUser(t, "decision-owner", nil, false)
			_, first := e.seedEndpointKey(t, owner, 'A')
			_, second := e.seedEndpointKey(t, owner, 'B')
			d := e.createDonation(t, owner, first, second)
			qualifyStandardDonation(t, e, d.ID)
			// Rejection removes model bindings. Keep current endpoint qualification
			// so this test continues to exercise receipt identity projection.
			if _, err := e.store.DB().Exec(`INSERT INTO admin_endpoint_tags(base_url,tag) SELECT canonical_base_url,'mainstream' FROM donation_keys WHERE donation_id=?`, d.ID); err != nil {
				t.Fatal(err)
			}
			id := parseTestID(t, d.ID)
			// Resolve every service of the first member; only the second is pending
			// when this review begins. Whole-donation readers still see both members.
			var items []UseReviewItem
			for _, use := range ownerUsesForTest(t, e, owner, id) {
				if use.DonationKeyID == d.Keys[0].ID {
					items = append(items, UseReviewItem{UseID: parseTestID(t, use.ID), ExpectedRevision: parseTestID(t, use.Revision), Decision: "reject", ReviewNote: "Earlier decision"})
				}
			}
			if len(items) == 0 {
				t.Fatal("missing initial service fixture")
			}
			resolved, err := e.service.reviewUses(context.Background(), reviewerAdmin, 0, id, items, donationMutation(t, 'U', http.MethodPost, routeAdminUses+"/review", []int64{id}, items))
			if err != nil {
				t.Fatal(err)
			}
			for _, item := range resolved.Value.Results {
				if !item.OK {
					t.Fatal("earlier rejection failed", item)
				}
			}
			p := authz.DefaultStewardPermissions(5)
			p.DonationScope = initialScope
			p.Permissions["donations.read_all"] = true
			writeDonationPolicy(t, e, actor, p)
			current, err := e.service.GetAdmin(context.Background(), id)
			if err != nil {
				t.Fatal(err)
			}
			input := ReviewInput{Decision: "reject", ExpectedRevision: parseTestID(t, current.Revision), Reason: "Reviewed pending submission"}
			mutation := donationMutation(t, 'R', http.MethodPost, routeStewardReview, []int64{id}, input)
			saved, err := e.service.ReviewSteward(context.Background(), actor, id, mutation, input)
			wantKeys := 2
			if err != nil || len(saved.Value.Keys) != wantKeys {
				t.Fatalf("fresh rejection lost authorized keys: %+v %v", saved, err)
			}
			replayed, err := e.service.ReviewSteward(context.Background(), actor, id, mutation, input)
			if err != nil || !replayed.Replayed || !bytes.Equal(saved.Body, replayed.Body) {
				t.Fatalf("rejection replay changed: %s != %s, %v", saved.Body, replayed.Body, err)
			}
			if bytes.Contains(saved.Body, []byte("standard_keys")) || bytes.Contains(saved.Body, []byte("donation_review_receipt")) {
				t.Fatal("internal receipt metadata exposed")
			}
			p.DonationScope = authz.DonationScopeStandard
			p.Permissions["donations.read_all"] = false
			writeDonationPolicy(t, e, actor, p)
			narrowed, err := e.service.ReviewSteward(context.Background(), actor, id, mutation, input)
			if err != nil || len(narrowed.Value.Keys) != 2 || narrowed.Value.Keys[0].ID != d.Keys[0].ID || narrowed.Value.Owner != nil || narrowed.Value.Reviewer != nil || narrowed.Value.Keys[0].EndpointKeyID != nil {
				t.Fatalf("receipt recovery failed current identity projection: %+v %v", narrowed, err)
			}
			p.DonationScope = authz.DonationScopeNone
			writeDonationPolicy(t, e, actor, p)
			if _, err := e.service.ReviewSteward(context.Background(), actor, id, mutation, input); !errors.Is(err, authz.ErrPermissionDenied) {
				t.Fatal("none replayed review", err)
			}
		})
	}
}
