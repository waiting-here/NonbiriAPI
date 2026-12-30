package activities

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"
)

func registerActivityUser(t *testing.T, f *activityFixture) *activityUserRoutes {
	t.Helper()
	service, err := NewService(ServiceConfig{Repository: f.repository})
	if err != nil {
		t.Fatal(err)
	}
	users := &activityUserRoutes{}
	if err := RegisterRoutes(users, &activityAdminRoutes{}, service); err != nil {
		t.Fatal(err)
	}
	return users
}

func (routes *activityUserRoutes) post(t *testing.T, user int64, path, key, body string, want int) []byte {
	t.Helper()
	handler := routes.handlers[http.MethodPost+" "+path]
	if handler == nil {
		t.Fatalf("missing POST %s", path)
	}
	request := httptest.NewRequest(http.MethodPost, path, bytes.NewBufferString(body))
	if key != "" {
		request.Header.Set("Idempotency-Key", "activity-test-receipt-"+key)
	}
	if body != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	out := httptest.NewRecorder()
	handler(out, request, UserPrincipal{UserID: user})
	if out.Code != want {
		t.Fatalf("POST %s returned %d, want %d: %s", path, out.Code, want, out.Body)
	}
	return out.Body.Bytes()
}

func (routes *activityUserRoutes) check(t *testing.T, user int64, path, key, body string, want map[string]string) {
	t.Helper()
	raw := routes.post(t, user, path+"/status", key, body, http.StatusOK)
	var got map[string]string
	if err := json.Unmarshal(raw, &got); err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("check %s returned %q, want %v", path, raw, want)
	}
}

type receiptReader struct {
	calls int
	deny  bool
}

func (auth *receiptReader) AuthorizeUserMutation(ctx context.Context, tx *sql.Tx, user int64) error {
	auth.calls++
	var active int
	if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM users WHERE id=?", user).Scan(&active); err != nil {
		return err
	}
	if auth.deny || active != 1 {
		return ErrForbidden
	}
	return nil
}

func TestWelfareReceiptAcrossMidnight(t *testing.T) {
	start := time.Date(2026, 12, 17, 23, 59, 55, 0, time.UTC).Unix()
	f := newActivityFixture(t, start)
	user, _ := f.seedUser("claim", false)
	other, _ := f.seedUser("other", false)
	var pool string
	if err := f.store.DB().QueryRow("SELECT id FROM shared_pools WHERE pool_type='welfare'").Scan(&pool); err != nil {
		t.Fatal(err)
	}
	f.fundPool(pool, 100000)
	f.setActivityConfig(true, true, false, 100000, 1000)
	users := registerActivityUser(t, f)
	auth := &receiptReader{}
	f.repository.userFinalAuth = auth
	const route = routeWelfareClaims
	const key = "welfare-before-midnight"
	const body = `{"expected_site_day":"2026-12-17"}`
	const next = `{"expected_site_day":"2026-12-18"}`
	wallet := f.gameWallet(user)
	snapshot := func() welfareMutationStorage { return captureWelfareMutationStorage(t, f, wallet.ID) }
	missing := map[string]string{"status": "not_recorded"}
	saved := map[string]string{"status": "applied", "awarded": "1", "site_day": "2026-12-17"}
	before := snapshot()
	users.check(t, user, route, key, body, missing)
	if snapshot() != before || auth.calls != 1 {
		t.Fatal("an absent lookup must authorize without reserving a key")
	}
	for _, bad := range []string{`{}`, `{"expected_site_day":"2026-02-29"}`, `{"expected_site_day":null}`, `{"expected_site_day":"2026-12-17","extra":true}`, `{"expected_site_day":"2026-12-17","expected_site_day":"2026-12-17"}`} {
		for _, target := range []string{route, route + "/status"} {
			users.post(t, user, target, key, bad, http.StatusBadRequest)
		}
	}
	users.post(t, user, route+"/status", "", body, http.StatusBadRequest)
	first := users.post(t, user, route, key, body, http.StatusOK)
	after := snapshot()
	if after.claims != before.claims+1 || after.entries == before.entries {
		t.Fatal("expected one recorded award")
	}
	f.clock.Add(10)
	users.check(t, user, route, key, body, saved)
	users.check(t, other, route, key, body, missing)
	users.post(t, user, route+"/status", key, next, http.StatusConflict)
	users.post(t, user, route+"/status", key, "", http.StatusConflict)
	auth.deny = true
	users.post(t, user, route+"/status", key, body, http.StatusForbidden)
	auth.deny = false
	replay := users.post(t, user, route, key, body, http.StatusOK)
	if !bytes.Equal(first, replay) {
		t.Fatal("a replay after midnight lost the original award")
	}
	users.post(t, user, route, "new-attempt", body, http.StatusConflict)
	if snapshot() != after {
		t.Fatal("lookup, replay or outdated day changed the ledger, claims or receipts")
	}
	users.post(t, user, route, "new-attempt", next, http.StatusOK)
	final := snapshot()
	if final.claims != after.claims+1 {
		t.Fatal("a rejected stale day must leave the new day available")
	}
	f.clock.Store(start + 86400 - 1)
	users.check(t, user, route, key, body, saved)
	f.clock.Add(1)
	users.check(t, user, route, key, body, missing)
	if snapshot() != final {
		t.Fatal("reads must not clean up or renew expired records")
	}
}

func TestWelfareReceiptSeparatesZeroAwardFromLaterClaim(t *testing.T) {
	f := newActivityFixture(t, time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC).Unix())
	user, _ := f.seedUser("zero", false)
	f.setActivityConfig(true, true, false, 100000, 1000)
	users := registerActivityUser(t, f)
	const route = routeWelfareClaims
	const key = "legacy-zero-award"
	users.post(t, user, route, key, "", http.StatusOK)
	zero := map[string]string{"status": "applied", "awarded": "0", "site_day": "2026-12-17"}
	users.check(t, user, route, key, "", zero)
	if countActivityRows(t, f.store.DB(), "SELECT COUNT(*) FROM welfare_claims") != 0 {
		t.Fatal("zero consumed the day")
	}
	var pool string
	if err := f.store.DB().QueryRow("SELECT id FROM shared_pools WHERE pool_type='welfare'").Scan(&pool); err != nil {
		t.Fatal(err)
	}
	f.fundPool(pool, 100000)
	users.post(t, user, route, "second-tab", "", http.StatusOK)
	users.check(t, user, route, key, "", zero)
	users.check(t, user, route, "second-tab", "", map[string]string{"status": "applied", "site_day": "2026-12-17", "awarded": "1"})
	if countActivityRows(t, f.store.DB(), "SELECT COUNT(*) FROM welfare_claims") != 1 {
		t.Fatal("expected one claim")
	}
}

func TestThursdayInsufficientCreditsIsARejectionWithoutAnEntry(t *testing.T) {
	opensAt := beijingThursday(2027, 2, 11)
	f := newActivityFixture(t, opensAt-1)
	user, _ := f.seedUser("short-by-one", false)
	f.fundUser(user, 49999)
	f.fundGame(user, 50000)
	created, _, err := f.repository.PutThursdayNext(t.Context(), f.adminID, f.control(http.MethodPut, routeAdminThursdayNext, nil), ThursdayNextMutation{
		ExpectedRevision: f.configRevision(), PeriodKey: "2027-02-11", OpensAt: opensAt, Entry: "50", PerUserLimit: 2,
	})
	if err != nil {
		t.Fatal(err)
	}
	f.setActivityConfig(true, false, true, 0, 0)
	f.clock.Store(opensAt)
	users := registerActivityUser(t, f)
	const path = routeThursdayContributions
	period := created.Value.ID
	for i, count := range []string{"1", "2"} {
		if i > 0 {
			f.fundUser(user, 49999)
		}
		revision := f.period(period).revision
		body := fmt.Sprintf(`{"period_id":%q,"expected_revision":"%d"}`, period, revision)
		key := "declined-" + count
		raw := users.post(t, user, path, key, body, http.StatusForbidden)
		var result struct {
			Error struct {
				Code string `json:"code"`
			} `json:"error"`
		}
		if err := json.Unmarshal(raw, &result); err != nil || result.Error.Code != "insufficient_credits" {
			t.Fatalf("entry %s with 49.999 general credits returned %s", count, raw)
		}
		assertUserBalance(t, f.store.DB(), user, "49999")
		if f.period(period).revision != revision {
			t.Fatalf("rejected entry %s changed the period", count)
		}
		users.check(t, user, path, key, body, map[string]string{"status": "not_recorded"})

		f.fundUser(user, 1)
		key = "accepted-" + count
		users.post(t, user, path, key, body, http.StatusOK)
		users.check(t, user, path, key, body, map[string]string{"status": "applied", "count": count})
		assertUserBalance(t, f.store.DB(), user, "0")
	}
}

func TestContributionReceiptCountsOnlyThroughOwnEntry(t *testing.T) {
	opensAt := beijingThursday(2027, 2, 11)
	f := newActivityFixture(t, opensAt-1)
	user, wallet := f.seedUser("participant", false)
	other, _ := f.seedUser("other", false)
	f.fundUser(user, 10000)
	created, _, err := f.repository.PutThursdayNext(t.Context(), f.adminID, f.control(http.MethodPut, routeAdminThursdayNext, nil), ThursdayNextMutation{
		ExpectedRevision: f.configRevision(), PeriodKey: "2027-02-11", OpensAt: opensAt, Entry: "1.5", PerUserLimit: 4, PumpsBP: PumpsBP{},
	})
	if err != nil {
		t.Fatal(err)
	}
	f.setActivityConfig(true, false, true, 0, 0)
	f.clock.Store(opensAt)
	period := created.Value.ID
	body := func() string {
		return fmt.Sprintf(`{"period_id":%q,"expected_revision":"%d"}`, period, f.period(period).revision)
	}
	first := body()
	users := registerActivityUser(t, f)
	const route = routeThursdayContributions
	const key = "entry-from-first-tab"
	missing := map[string]string{"status": "not_recorded"}
	users.check(t, user, route, key, first, missing)
	users.post(t, user, route, key, first, http.StatusOK)
	second := body()
	users.post(t, user, route, "another-entry", second, http.StatusOK)
	before := captureWelfareMutationStorage(t, f, wallet.ID)
	version := f.period(period).revision
	users.check(t, user, route, key, first, map[string]string{"status": "applied", "count": "1"})
	users.check(t, user, route, "another-entry", second, map[string]string{"status": "applied", "count": "2"})
	users.check(t, other, route, key, first, missing)
	users.check(t, user, route, "not-sent", first, missing)
	users.post(t, user, route+"/status", key, second, http.StatusConflict)
	users.post(t, user, route+"/status", key, `{}`, http.StatusBadRequest)
	users.post(t, user, routeWelfareClaims+"/status", key, "", http.StatusConflict)
	users.post(t, user, route, key, first, http.StatusOK)
	after := captureWelfareMutationStorage(t, f, wallet.ID)
	if before != after || f.period(period).revision != version {
		t.Fatal("looking up an entry or replaying it must not charge or advance the period")
	}
}
