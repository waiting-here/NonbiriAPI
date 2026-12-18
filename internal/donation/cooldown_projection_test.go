package donation

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
	"github.com/waiting-here/NonbiriAPI/internal/pagination"
)

func TestCooldownProjectionMatchesOwnerManagementSummaryAndExport(t *testing.T) {
	e := newDonationTestEnv(t)
	ctx := context.Background()
	owner := e.seedUser(t, "cooldown-owner", nil, false)
	level := int64(6)
	steward := e.seedUser(t, "cooldown-steward", &level, false)
	e.seedUser(t, "", nil, true)
	d, _ := createBrowseDonation(t, e, owner, 'c', "")
	id, key := parseTestID(t, d.ID), parseTestID(t, d.Keys[0].ID)
	until := e.clock.Load() + 60
	e.approveFixtureUses(t, id)
	if _, err := e.store.DB().Exec("INSERT INTO donation_key_cooldowns(donation_key_id,rate_limited_until,updated_at) VALUES(?,?,?)", key, until, e.clock.Load()); err != nil {
		t.Fatal(err)
	}
	assertState := func(want string, deadline *int64) {
		t.Helper()
		own, err := e.service.GetOwner(ctx, owner, id)
		if err != nil {
			t.Fatal(err)
		}
		admin, err := e.service.GetAdmin(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		managed, err := e.service.GetSteward(ctx, steward, id)
		if err != nil {
			t.Fatal(err)
		}
		ownerPage, err := e.service.KeysOwnerPage(ctx, owner, id, pagination.Default())
		if err != nil {
			t.Fatal(err)
		}
		adminPage, err := e.service.KeysAdminPage(ctx, id, pagination.Default())
		if err != nil {
			t.Fatal(err)
		}
		stewardPage, err := e.service.KeysStewardPage(ctx, steward, id, pagination.Default())
		if err != nil {
			t.Fatal(err)
		}
		for _, got := range []DonationKey{own.Keys[0], ownerKey(admin.Keys[0]), ownerKey(AdminDonationKey(managed.Keys[0])), ownerPage.Data[0].DonationKey, adminPage.Data[0].DonationKey, stewardPage.Data[0].DonationKey} {
			if got.CharityState != want || (got.RateLimitedUntil == nil) != (deadline == nil) || deadline != nil && *got.RateLimitedUntil != *deadline {
				t.Fatalf("want %s/%v got %+v", want, deadline, got)
			}
		}
		summary, err := e.service.DonationsOwnerPage(ctx, owner, ManagementFilter{}, pagination.Default())
		if err != nil {
			t.Fatal(err)
		}
		if summary.Data[0].StateCounts[want] != "1" {
			t.Fatal(summary)
		}
		if want == "rate_limited" {
			expectPageRefresh(t, summary, until)
		} else {
			expectPageRefresh(t, summary, 0)
		}
		tx, err := e.store.DB().BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		exported, err := e.service.ExportUser(ctx, tx, owner, 100)
		tx.Rollback()
		if err != nil {
			t.Fatal(err)
		}
		got := exported[0].Keys[0]
		if got.CharityState != want || (got.RateLimitedUntil == nil) != (deadline == nil) || deadline != nil && *got.RateLimitedUntil != *deadline {
			t.Fatal(got)
		}
		encoded, _ := json.Marshal(exported)
		if !strings.Contains(string(encoded), "\"rate_limited_until\":") {
			t.Fatal("export missing explicit deadline")
		}
	}
	assertState("rate_limited", &until)
	// Split token exhaustion and physical/manual suspension remain authoritative.
	if _, err := e.store.DB().Exec("UPDATE donation_keys SET input_token_limit_mag=nbi_u128(0),input_token_reserve=1,output_token_reserve=1 WHERE id=?", key); err != nil {
		t.Fatal(err)
	}
	assertState("exhausted", &until)
	if _, err := e.store.DB().Exec("UPDATE donation_keys SET input_token_limit_mag=NULL,enabled=0 WHERE id=?", key); err != nil {
		t.Fatal(err)
	}
	assertState("disabled", &until)
	e.clock.Store(until)
	assertState("disabled", nil)
	if _, err := e.store.DB().Exec("UPDATE donation_keys SET enabled=1 WHERE id=?", key); err != nil {
		t.Fatal(err)
	}
	assertState("available", nil)
}

func expectPageRefresh(t *testing.T, page any, want int64) {
	t.Helper()
	body, err := json.Marshal(page)
	if err != nil {
		t.Fatal(err)
	}
	var view struct {
		RefreshAt *int64 `json:"refresh_at"`
	}
	if err := json.Unmarshal(body, &view); err != nil {
		t.Fatal(err)
	}
	if want == 0 {
		if strings.Contains(string(body), `"refresh_at":`) {
			t.Fatalf("unexpected scheduled refresh at %v", view.RefreshAt)
		}
	} else if view.RefreshAt == nil {
		t.Fatalf("page did not schedule a read at %d", want)
	} else if *view.RefreshAt != want {
		t.Fatalf("refresh at %d, want %d", *view.RefreshAt, want)
	}
}

func TestDonationSummarySchedulesOnlyVisibleStateChanges(t *testing.T) {
	e := newDonationTestEnv(t)
	owner := e.seedUser(t, "summary-clock", nil, false)
	level := int64(6)
	steward := e.seedUser(t, "summary-steward", &level, false)
	e.seedUser(t, "", nil, true)
	d := createStatusDonation(t, e, owner, 'a', contract.NativeServiceChatCompletions, contract.NativeServiceEmbeddings)
	other := createStatusDonation(t, e, owner, 'b', contract.NativeServiceEmbeddings)
	e.approveFixtureUses(t, 0)
	key := parseTestID(t, d.Keys[0].ID)
	seedStatusHealth(t, e, key, contract.NativeServiceChatCompletions, 2, false)
	seedStatusHealth(t, e, key, contract.NativeServiceEmbeddings, 1, false)
	now := e.clock.Load()
	run := func(statement string, args ...any) {
		t.Helper()
		if _, err := e.store.DB().Exec(statement, args...); err != nil {
			t.Fatal(err)
		}
	}
	run("UPDATE donation_keys SET expires_at=? WHERE donation_id=?", now+15, other.ID)
	run("INSERT INTO donation_key_cooldowns(donation_key_id,rate_limited_until,updated_at) VALUES(?,?,?)", key, now+30, now)
	run(`UPDATE donation_service_health SET retry_after_until=CASE WHEN native_service_bit=1 THEN ? ELSE ? END`, now+20, now+90)
	run(`UPDATE donation_service_health SET backoff_period='day',backoff_source='builtin',backoff_retry_at=?,backoff_episode=1,backoff_stage=1 WHERE native_service_bit=1`, now+60)
	filter := ManagementFilter{Query: d.ID}
	check := func(state string, want int64) {
		t.Helper()
		ownerPage, err := e.service.DonationsOwnerPage(t.Context(), owner, filter, pagination.Default())
		if err != nil || len(ownerPage.Data) != 1 || ownerPage.Data[0].StateCounts[state] != "1" {
			t.Fatalf("owner %s: %v %v", state, ownerPage, err)
		}
		expectPageRefresh(t, ownerPage, want)
		admin, err := e.service.DonationsAdminPage(t.Context(), filter, pagination.Default())
		if err != nil || len(admin.Data) != 1 || admin.Data[0].StateCounts[state] != "1" {
			t.Fatalf("admin %s: %v %v", state, admin, err)
		}
		expectPageRefresh(t, admin, want)
		managed, err := e.service.DonationsStewardPage(t.Context(), steward, filter, pagination.Default())
		if err != nil || len(managed.Data) != 1 || managed.Data[0].StateCounts[state] != "1" {
			t.Fatalf("steward %s: %v %v", state, managed, err)
		}
		expectPageRefresh(t, managed, want)
	}
	// A key-wide gate and a per-service wait must both clear. Either healthy service suffices.
	check("rate_limited", now+60)
	all, err := e.service.DonationsOwnerPage(t.Context(), owner, ManagementFilter{}, pagination.Default())
	if err != nil {
		t.Fatal(err)
	}
	expectPageRefresh(t, all, now+15)
	run("UPDATE donation_service_health SET failure_disabled=1 WHERE native_service_bit=1")
	check("rate_limited", now+90)
	run("UPDATE donation_service_health SET failure_disabled=0 WHERE native_service_bit=1")
	run("UPDATE donation_key_cooldowns SET rate_limited_until=? WHERE donation_key_id=?", now+70, key)
	check("rate_limited", now+70)
	e.clock.Store(now + 70)
	check("available", 0)
	run("UPDATE donation_keys SET expires_at=? WHERE id=?", now+80, key)
	check("available", now+80)
	e.clock.Store(now + 80)
	check("expired", 0)
}
