package activities

import (
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"
)

func TestActivityProjectionRefreshesAtSiteMidnight(t *testing.T) {
	midnight := time.Date(2026, 12, 19, 0, 0, 0, 0, time.FixedZone("site", -3*3600-1800)).Unix()
	f := newActivityFixture(t, midnight-2)
	id, _ := f.seedUser("across-midnight", false)
	f.setActivityConfig(true, true, false, 20000, 1000)
	if _, err := f.store.DB().Exec("UPDATE site_config SET value='-210' WHERE key=?", configSiteTimezone); err != nil {
		t.Fatal(err)
	}
	before := expectActivityRefresh(t, f, id, midnight)
	if before.Welfare.SiteDay != "2026-12-18" {
		t.Fatal(before.Welfare.SiteDay)
	}
	f.clock.Store(midnight)
	after := expectActivityRefresh(t, f, id, midnight+86400)
	if after.Welfare.SiteDay != "2026-12-19" {
		t.Fatal(after.Welfare.SiteDay)
	}
	f.setActivityConfig(false, true, false, 20000, 1000)
	expectActivityRefresh(t, f, id, 0)
	f.setActivityConfig(true, false, false, 20000, 1000)
	expectActivityRefresh(t, f, id, 0)
	f.setActivityConfig(false, true, false, 20000, 1000)
	if _, err := f.store.DB().Exec("UPDATE site_config SET value='' WHERE key=?", configSiteTimezone); err != nil {
		t.Fatal(err)
	}
	expectActivityRefresh(t, f, id, 0)
	// Enabling the master without a timezone remains an invalid configuration.
	if _, err := f.store.DB().Exec("UPDATE site_config SET value='1' WHERE key=?", configActivitiesEnabled); err != nil {
		t.Fatal(err)
	}
	if _, err := f.repository.GetActivities(t.Context(), id); !errors.Is(err, ErrInvariant) {
		t.Fatalf("missing timezone with master enabled returned %v", err)
	}
}

func TestActivityProjectionRefreshesAtThursdayChanges(t *testing.T) {
	open := beijingThursday(2027, 2, 11)
	f := newActivityFixture(t, open-2)
	id, _ := f.seedUser("waiting-for-entry", false)
	other, _ := f.seedUser("waiting-for-draw", false)
	f.fundUser(id, 10000)
	result, _, err := f.repository.PutThursdayNext(t.Context(), f.adminID, f.control(http.MethodPut, routeAdminThursdayNext, nil), ThursdayNextMutation{
		ExpectedRevision: f.configRevision(), PeriodKey: "2027-02-11", OpensAt: open, Entry: "1.5", PerUserLimit: 4, PumpsBP: PumpsBP{},
	})
	if err != nil {
		t.Fatal(err)
	}
	f.setActivityConfig(true, true, true, 20000, 1000)
	expectActivityRefresh(t, f, id, open)
	f.clock.Store(open)
	// The site uses UTC, so welfare renews before the Beijing closing time.
	expectActivityRefresh(t, f, id, open+8*3600)
	f.setActivityConfig(true, false, true, 0, 0)
	expectActivityRefresh(t, f, id, open+86400)
	period := result.Value.ID
	_, _, err = f.repository.ContributeThursday(t.Context(), id, f.control(http.MethodPost, routeThursdayContributions, nil), ThursdayContributionInput{
		PeriodID: period, ExpectedRevision: f.period(period).revision,
	})
	if err != nil {
		t.Fatal(err)
	}
	f.clock.Store(open + 86400)
	expectActivityRefresh(t, f, id, 0)
	for i := 0; i < 12; i++ {
		step, _, err := f.repository.RunSettlementStep(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if !step.Changed {
			break
		}
	}
	if view := expectActivityRefresh(t, f, id, open+7*86400); view.Thursday.LastResult == nil {
		t.Fatal("missing personal result")
	}
	expectActivityRefresh(t, f, other, 0)
	f.clock.Store(open + 7*86400)
	if view := expectActivityRefresh(t, f, id, 0); view.Thursday.LastResult != nil {
		t.Fatal("expired result still shown")
	}
}

// Compare both the stream projection and the JSON served by the activities endpoint.
func expectActivityRefresh(t *testing.T, f *activityFixture, user, want int64) ActivitiesSnapshot {
	t.Helper()
	projection, err := f.repository.ProjectActivities(t.Context(), user)
	if err != nil {
		t.Fatal(err)
	}
	view, err := f.repository.GetActivities(t.Context(), user)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(view)
	if err != nil {
		t.Fatal(err)
	}
	for _, data := range [][]byte{projection.Data, raw} {
		var wire struct {
			At *int64 `json:"refresh_at"`
		}
		if err := json.Unmarshal(data, &wire); err != nil {
			t.Fatal(err)
		}
		if want == 0 {
			if wire.At != nil {
				t.Fatalf("unexpected refresh at %d", *wire.At)
			}
			continue
		}
		if wire.At == nil {
			t.Fatalf("missing refresh at %d", want)
		}
		if *wire.At != want {
			t.Fatalf("refresh at %d, want %d", *wire.At, want)
		}
	}
	return view
}
