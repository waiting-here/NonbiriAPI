package donation

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

func serviceActionHTTP(t *testing.T, mux *http.ServeMux, method, path, body, key string, wantCode int) map[string]json.RawMessage {
	t.Helper()
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Idempotency-Key", key)
	if strings.HasPrefix(path, "/api/steward/") {
		permission := "donations.manage_keys"
		if strings.Contains(path, "/pending-review") {
			permission = "donations.review"
		}
		r = r.WithContext(authz.WithStewardPermission(r.Context(), permission))
	}
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != wantCode {
		t.Fatalf("%s %s returned %d, want %d: %s", method, path, w.Code, wantCode, w.Body.String())
	}
	if w.Code >= 400 {
		return nil
	}
	var value map[string]json.RawMessage
	if err := json.Unmarshal(w.Body.Bytes(), &value); err != nil {
		t.Fatal(err)
	}
	if strings.HasSuffix(path, "/status") {
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("receipt must not be cached")
		}
		for field := range value {
			if field != "status" && field != "failure_reset" {
				t.Fatalf("receipt returned extra field %q", field)
			}
		}
	}
	return value
}

func expectServiceStatus(t *testing.T, mux *http.ServeMux, path, body, key, want string) map[string]json.RawMessage {
	t.Helper()
	value := serviceActionHTTP(t, mux, http.MethodPost, path+"/status", body, key, http.StatusOK)
	if string(value["status"]) != strconv.Quote(want) {
		t.Fatalf("%s receipt: %s, want %s", path, value["status"], want)
	}
	return value
}

func TestDonationUseStatusReadsExactReceiptsAndNeverReplays(t *testing.T) {
	for _, level := range []int64{0, 1, 5, 6} {
		t.Run(fmt.Sprint(level), func(t *testing.T) {
			e := newDonationTestEnv(t)
			e.seedUser(t, "", nil, true)
			owner := e.seedUser(t, "change-owner", nil, false)
			_, physical := e.seedEndpointKey(t, owner, 'r')
			d := approvedResetDonation(t, e, owner, physical)
			useID, revision := seedResetHealth(t, e, parseTestID(t, d.Keys[0].ID))
			mux := http.NewServeMux()
			var prefix string
			var err error
			switch level {
			case 0:
				prefix = "/admin/api"
				err = RegisterAdminRoutes(recurringHTTPRegistrar{mux: mux}, e.service)
			case 1:
				prefix = "/api"
				err = RegisterOwnerRoutes(recurringHTTPRegistrar{mux: mux, actor: owner}, e.service)
			default:
				prefix = "/api/steward"
				steward := e.seedUser(t, "change-manager", &level, false)
				qualifyStandardDonation(t, e, d.ID)
				err = RegisterStewardRoutes(recurringHTTPRegistrar{mux: mux, actor: steward}, e.service)
			}
			if err != nil {
				t.Fatal(err)
			}
			path := fmt.Sprintf("%s/donations/%s/uses/%d", prefix, d.ID, useID)
			body := fmt.Sprintf(`{"expected_revision":"%d"}`, revision)
			key := strings.Repeat("k", 24)
			reset := path + "/failure-streak-reset"
			snapshot := func() string {
				t.Helper()
				var state string
				if err := e.store.DB().QueryRow(`SELECT json_array(u.revision,h.failure_disabled,hex(h.failure_streak),hex(h.streak_generation),h.retry_after_until,
(SELECT COUNT(*) FROM idempotency_records),(SELECT max(expires_at) FROM idempotency_records),
(SELECT COUNT(*) FROM management_operation_items)) FROM donation_uses u JOIN donation_service_health h ON h.use_id=u.id WHERE u.id=?`, useID).Scan(&state); err != nil {
					t.Fatal(err)
				}
				return state
			}
			before := snapshot()
			expectServiceStatus(t, mux, reset, body, key, "not_recorded")
			if before != snapshot() {
				t.Fatal("looking up a missing reset performed work")
			}
			receipt := serviceActionHTTP(t, mux, http.MethodPost, reset, body, key, http.StatusOK)
			saved := snapshot()
			if before == saved || receipt["failure_reset"] == nil {
				t.Fatal("expected a completed reset")
			}
			e.clock.Add(7)
			for range 2 {
				status := expectServiceStatus(t, mux, reset, body, key, "applied")
				if string(status["failure_reset"]) != string(receipt["failure_reset"]) {
					t.Fatal("lost the original service result")
				}
			}
			expectServiceStatus(t, mux, reset, body, strings.Repeat("n", 24), "superseded")
			serviceActionHTTP(t, mux, http.MethodPost, path+"/rate-limit-release/status", body, key, http.StatusConflict)
			if saved != snapshot() {
				t.Fatal("check changed the service or its receipt")
			}
			current := fmt.Sprintf(`{"expected_revision":"%d"}`, revision+1)
			releaseKey := strings.Repeat("x", 24)
			expectServiceStatus(t, mux, path+"/rate-limit-release", current, releaseKey, "not_recorded")
			serviceActionHTTP(t, mux, http.MethodPost, path+"/rate-limit-release", current, releaseKey, http.StatusOK)
			expectServiceStatus(t, mux, path+"/rate-limit-release", current, releaseKey, "applied")
			expectServiceStatus(t, mux, reset, body, key, "applied")
			e.clock.Add(86400 - 7)
			expectServiceStatus(t, mux, reset, body, key, "superseded")
		})
	}
}

func TestDonationUseStatusPauseAndWithdrawAreIndependent(t *testing.T) {
	e := newDonationTestEnv(t)
	e.seedUser(t, "", nil, true)
	owner := e.seedUser(t, "change-owner", nil, false)
	_, physical := e.seedEndpointKey(t, owner, 's')
	d := e.createDonation(t, owner, physical)
	id := parseTestID(t, d.ID)
	use := ownerUsesForTest(t, e, owner, id)[0]
	mux := http.NewServeMux()
	if err := RegisterOwnerRoutes(recurringHTTPRegistrar{mux: mux, actor: owner}, e.service); err != nil {
		t.Fatal(err)
	}
	path := "/api/donations/" + d.ID + "/uses/" + use.ID
	body := fmt.Sprintf(`{"expected_revision":%q,"enabled":false}`, use.Revision)
	pause := strings.Repeat("r", 24)
	expectServiceStatus(t, mux, path, body, pause, "not_recorded")
	updated := serviceActionHTTP(t, mux, http.MethodPatch, path, body, pause, http.StatusOK)
	expectServiceStatus(t, mux, path, body, pause, "applied")
	serviceActionHTTP(t, mux, http.MethodPost, path+"/status", strings.Replace(body, "false", "true", 1), pause, http.StatusConflict)
	pending := fmt.Sprintf(`{"expected_revision":%s}`, updated["revision"])
	cancel := strings.Repeat("p", 24)
	expectServiceStatus(t, mux, path+"/pending", pending, cancel, "not_recorded")
	serviceActionHTTP(t, mux, http.MethodDelete, path+"/pending", pending, cancel, http.StatusOK)
	expectServiceStatus(t, mux, path+"/pending", pending, cancel, "applied")
	expectServiceStatus(t, mux, path, body, pause, "applied")
	after, err := e.service.UsesPage(context.Background(), recurringOwner, owner, id, UseFilter{}, pagination.Default())
	if err != nil || len(after.Data) == 0 || after.Data[0].Pending != nil || after.Data[0].Enabled {
		t.Fatalf("unexpected current state: %+v, %v", after, err)
	}
}

func TestPendingReviewStatusRechecksPermissionsAndWholeSubmission(t *testing.T) {
	for _, level := range []int64{5, 6} {
		t.Run(fmt.Sprint(level), func(t *testing.T) {
			e, _, d := agentReviewFixture(t)
			actor := e.seedUser(t, "review-status", &level, false)
			qualifyStandardDonation(t, e, d.ID)
			tx, err := e.store.DB().BeginTx(t.Context(), nil)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback()
			snap, err := pendingSubmissionTx(t.Context(), tx, parseTestID(t, d.ID))
			if err != nil || len(snap.Pending) < 2 {
				t.Fatalf("fixture missing pending services: %v", err)
			}
			tx.Rollback()
			input := PendingReviewInput{ExpectedRevision: snap.Revision, Decision: "reject", Reason: "Verify the source\r\nTry again"}
			for _, v := range snap.Pending {
				input.Uses = append(input.Uses, v.PendingReviewUse)
			}
			encode := func(input PendingReviewInput) string {
				raw, err := json.Marshal(input)
				if err != nil {
					t.Fatal(err)
				}
				return string(raw)
			}
			path := "/api/steward/donations/" + d.ID + "/pending-review"
			key := strings.Repeat("H", 22)
			mux := http.NewServeMux()
			if err = RegisterStewardRoutes(recurringHTTPRegistrar{mux: mux, actor: actor}, e.service); err != nil {
				t.Fatal(err)
			}
			partial := input
			partial.Uses = input.Uses[:1]
			expectServiceStatus(t, mux, path, encode(partial), key, "superseded")
			expectServiceStatus(t, mux, path, encode(input), key, "not_recorded")
			serviceActionHTTP(t, mux, http.MethodPost, path, encode(input), key, http.StatusOK)
			input.Reason = strings.ReplaceAll(input.Reason, "\r\n", "\n")
			// Rejecting a pending submission clears its live model bindings.
			if level == 5 {
				serviceActionHTTP(t, mux, http.MethodPost, path+"/status", encode(input), key, http.StatusNotFound)
				policy := authz.DefaultStewardPermissions(5)
				policy.DonationScope = authz.DonationScopeFull
				writeDonationPolicy(t, e, actor, policy)
			}
			expectServiceStatus(t, mux, path, encode(input), key, "applied")
			serviceActionHTTP(t, mux, http.MethodPost, path+"/status", encode(partial), key, http.StatusConflict)
			if level == 5 {
				policy := authz.DefaultStewardPermissions(5)
				policy.Permissions["donations.review"] = false
				writeDonationPolicy(t, e, actor, policy)
			} else if _, err = e.store.DB().Exec("UPDATE users SET level=4 WHERE id=?", actor); err != nil {
				t.Fatal(err)
			}
			serviceActionHTTP(t, mux, http.MethodPost, path+"/status", encode(input), key, http.StatusForbidden)
		})
	}
}
