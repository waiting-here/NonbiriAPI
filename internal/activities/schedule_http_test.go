package activities

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

func registerActivityAdmin(t *testing.T, fixture *activityFixture) *activityAdminRoutes {
	t.Helper()
	service, err := NewService(ServiceConfig{Repository: fixture.repository})
	if err != nil {
		t.Fatal(err)
	}
	admins := &activityAdminRoutes{}
	if err := RegisterRoutes(&activityUserRoutes{}, admins, service); err != nil {
		t.Fatal(err)
	}
	return admins
}

func (routes *activityAdminRoutes) call(t *testing.T, actor int64, method, route, id, key, body string, status int) []byte {
	t.Helper()
	request := httptest.NewRequest(method, route, bytes.NewBufferString(body))
	request.Header.Set("Idempotency-Key", "activity-http-test-"+key)
	if id != "" {
		request.SetPathValue("periodId", id)
	}
	recorder := httptest.NewRecorder()
	handler := routes.handlers[method+" "+route]
	if handler == nil {
		t.Fatalf("missing %s %s", method, route)
	}
	handler(recorder, request, AdminPrincipal{UserID: actor})
	if recorder.Code != status {
		t.Fatalf("%s %s (%s): status=%d, want %d, body=%s", method, route, key, recorder.Code, status, recorder.Body.String())
	}
	return recorder.Body.Bytes()
}

func scheduleBody(opensAt int64, target, revision, entry, literature string) string {
	return fmt.Sprintf(`{%s"expected_revision":%q,"period_key":"2027-02-25","opens_at":%d,"entry":%q,"literature":%q,"per_user_limit":1,"pumps_bp":{"platform":0,"welfare":0,"next_pool":0}}`,
		target, revision, opensAt, entry, literature)
}

func TestThursdayScheduleDistinguishesCreateFromEditAtSameRevision(t *testing.T) {
	opensAt := beijingThursday(2027, 2, 25)
	fixture := newActivityFixture(t, opensAt-60)
	admins := registerActivityAdmin(t, fixture)
	put := func(key, body string, status int) Period {
		t.Helper()
		result := admins.call(t, fixture.adminID, http.MethodPut, routeAdminThursdayNext, "", key, body, status)
		var period Period
		if status == http.StatusOK {
			if err := json.Unmarshal(result, &period); err != nil {
				t.Fatal(err)
			}
		}
		return period
	}
	firstBody := scheduleBody(opensAt, "", "1", "1.5", "first")
	first := put("first-create-schedule", firstBody, http.StatusOK)
	if first.Revision != "1" || first.ID == "" {
		t.Fatalf("unexpected created period: %+v", first)
	}
	put("second-create-schedule", scheduleBody(opensAt, "", "1", "7", "second"), http.StatusConflict)
	other := `"expected_period_id":"thu_AAAAAAAAAAAAAAAAAAAAAA",`
	put("wrong-target-schedule", scheduleBody(opensAt, other, "1", "7", "second"), http.StatusConflict)
	for i, id := range []string{`null`, `""`, `"invalid"`, `"pol_AAAAAAAAAAAAAAAAAAAAAA"`, `true`} {
		put(fmt.Sprintf("invalid-schedule-target-%d", i), scheduleBody(opensAt, `"expected_period_id":`+id+",", "1", "7", "second"), http.StatusBadRequest)
	}

	target := fmt.Sprintf(`"expected_period_id":%q,`, first.ID)
	put("first-create-schedule", scheduleBody(opensAt, target, "1", "1.5", "first"), http.StatusConflict)
	edited := put("edit-named-schedule", scheduleBody(opensAt, target, "1", "3", "edited"), http.StatusOK)
	if edited.ID != first.ID || edited.Revision != "2" || edited.Literature != "edited" {
		t.Fatalf("unexpected edited period: %+v", edited)
	}
	put("edit-stale-schedule", scheduleBody(opensAt, target, "1", "7", "stale"), http.StatusConflict)
	replayed := put("first-create-schedule", firstBody, http.StatusOK)
	if replayed.ID != first.ID || replayed.Literature != "first" || replayed.Revision != "1" {
		t.Fatalf("creation receipt changed: %+v", replayed)
	}
	fixture.clock.Store(opensAt)
	put("edit-started-schedule", scheduleBody(opensAt, target, "2", "7", "started"), http.StatusConflict)
}

func TestThursdayScheduleDoesNotRecreateMissingEditTarget(t *testing.T) {
	opensAt := beijingThursday(2027, 2, 25)
	fixture := newActivityFixture(t, opensAt-60)
	admins := registerActivityAdmin(t, fixture)
	other := `"expected_period_id":"thu_AAAAAAAAAAAAAAAAAAAAAA",`
	admins.call(t, fixture.adminID, http.MethodPut, routeAdminThursdayNext, "", "edit-missing-schedule",
		scheduleBody(opensAt, other, "1", "7", "second"), http.StatusConflict)
}

// Requests sent before the target field existed must keep their old digest.
// Seed an edit receipt using the previous body and the known period in the
// repository, then ask for it over HTTP with the old request.
func TestThursdayScheduleLegacyEditReceiptSurvivesNewTargetCheck(t *testing.T) {
	opensAt := beijingThursday(2027, 2, 25)
	f := newActivityFixture(t, opensAt-60)
	admins := registerActivityAdmin(t, f)
	var first Period
	if err := json.Unmarshal(admins.call(t, f.adminID, http.MethodPut, routeAdminThursdayNext, "", "legacy-create",
		scheduleBody(opensAt, "", "1", "1.5", "first"), http.StatusOK), &first); err != nil {
		t.Fatal(err)
	}
	body := scheduleBody(opensAt, "", "1", "7", "legacy")
	var legacy map[string]any
	if err := json.Unmarshal([]byte(body), &legacy); err != nil {
		t.Fatal(err)
	}
	mutation := f.control(http.MethodPut, routeAdminThursdayNext, legacy)
	mutation.IdempotencyKey = "activity-http-test-legacy-edit"
	saved, _, err := f.repository.PutThursdayNext(t.Context(), f.adminID, mutation, ThursdayNextMutation{
		ExpectedPeriodID: first.ID, ExpectedRevision: 1, PeriodKey: first.PeriodKey,
		OpensAt: opensAt, Entry: "7", Literature: "legacy", PerUserLimit: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	f.clock.Store(opensAt)
	if got := admins.call(t, f.adminID, http.MethodPut, routeAdminThursdayNext, "", "legacy-edit", body, http.StatusOK); !bytes.Equal(got, saved.Body) {
		t.Fatalf("legacy edit receipt changed: %s", got)
	}
}

func TestThursdayScheduleConcurrentCreatorsKeepOneDraft(t *testing.T) {
	opensAt := beijingThursday(2027, 2, 25)
	f := newActivityFixture(t, opensAt-60)
	inputs := []ThursdayNextMutation{
		{ExpectedRevision: 1, PeriodKey: "2027-02-25", OpensAt: opensAt, Entry: "1.5", Literature: "first", PerUserLimit: 3},
		{ExpectedRevision: 1, PeriodKey: "2027-02-25", OpensAt: opensAt, Entry: "7", Literature: "second", PerUserLimit: 1},
	}
	start := make(chan struct{})
	var wait sync.WaitGroup
	results := make([]error, len(inputs))
	commands := make([]ControlMutation, len(inputs))
	send := func(i int) error {
		_, _, err := f.repository.PutThursdayNext(t.Context(), f.adminID, commands[i], inputs[i])
		return err
	}
	for i, input := range inputs {
		commands[i] = f.control(http.MethodPut, routeAdminThursdayNext, input)
		wait.Go(func() {
			<-start
			results[i] = send(i)
		})
	}
	close(start)
	wait.Wait()
	winner := -1
	for i, result := range results {
		if errors.Is(result, ErrRetryable) {
			result = send(i)
		}
		if result == nil && winner == -1 {
			winner = i
			continue
		}
		if !errors.Is(result, ErrConflict) {
			t.Fatalf("unexpected second result: %v", result)
		}
	}
	state, err := f.repository.GetAdminThursday(t.Context(), f.adminID)
	p := state.Period
	if winner < 0 || err != nil || p == nil || p.Revision != "1" || p.Entry != inputs[winner].Entry ||
		p.Literature != inputs[winner].Literature || p.PerUserLimit != inputs[winner].PerUserLimit {
		t.Fatalf("winner=%d stored=%+v err=%v", winner, p, err)
	}
}
