package activities

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/managementlog"
)

func (routes *activityAdminRoutes) check(t *testing.T, actor int64, route, periodID, key, body, want string) {
	t.Helper()
	if _, logged := managementlog.DescribeRoute(http.MethodPost, route+"/status"); logged {
		t.Fatalf("receipt lookup classified as a mutation: %s", route)
	}
	out := routes.call(t, actor, http.MethodPost, route+"/status", periodID, key, body, http.StatusOK)
	var receipt map[string]string
	if err := json.Unmarshal(out, &receipt); err != nil || len(receipt) != 1 || receipt["status"] != want {
		t.Fatalf("check %s: got %q, want %s", route, out, want)
	}
}

func TestActivityControlReceiptsAreReadOnlyAndExpire(t *testing.T) {
	opensAt := beijingThursday(2027, 2, 25)
	f := newActivityFixture(t, opensAt-4*86400)
	auth := &inspectingAdminFinalAuth{}
	f.repository.adminFinalAuth = auth
	routes := registerActivityAdmin(t, f)
	const key = "change-settings"
	const patch = `{"expected_revision":"1","welfare":{"cap":"2","threshold":"0"}}`
	const changed = `{"expected_revision":"1","welfare":{"cap":"3","threshold":"0"}}`
	const idempotencyRows = `SELECT COUNT(*) FROM idempotency_records`
	before := countActivityRows(t, f.store.DB(), idempotencyRows)
	routes.check(t, f.adminID, routeAdminActivityConfig, "", key, patch, "not_recorded")
	if !auth.usedReadTx || auth.calls != 1 || f.configRevision() != 1 || countActivityRows(t, f.store.DB(), idempotencyRows) != before {
		t.Fatal("checking an absent request must authenticate without reserving or modifying anything")
	}
	routes.call(t, f.adminID, http.MethodPatch, routeAdminActivityConfig, "", key, patch, http.StatusOK)
	routes.check(t, f.adminID, routeAdminActivityConfig, "", key, patch, "applied")
	routes.call(t, f.adminID, http.MethodPost, routeAdminActivityConfig+"/status", "", key, changed, http.StatusConflict)
	routes.call(t, f.adminID, http.MethodPost, routeAdminActivityConfig+"/status", "", key, `{"expected_revision":"1"}`, http.StatusBadRequest)
	routes.call(t, f.adminID, http.MethodPost, routeAdminThursdayNext+"/status", "", key, scheduleBody(opensAt, "", "1", "7", "first"), http.StatusConflict)
	auth.forcedFailure = ErrForbidden
	routes.call(t, f.adminID, http.MethodPost, routeAdminActivityConfig+"/status", "", key, patch, http.StatusForbidden)
	auth.forcedFailure = nil
	f.clock.Add(86400 - 1)
	routes.check(t, f.adminID, routeAdminActivityConfig, "", key, patch, "applied")
	f.clock.Add(1)
	routes.check(t, f.adminID, routeAdminActivityConfig, "", key, patch, "not_recorded")
	if f.configRevision() != 2 || countActivityRows(t, f.store.DB(), idempotencyRows) != before+1 {
		t.Fatal("receipt reads must not patch settings or prune expired rows")
	}
}

func TestActivityControlReceiptsDoNotCreateOrEditPeriods(t *testing.T) {
	opensAt := beijingThursday(2027, 2, 25)
	f := newActivityFixture(t, opensAt-60)
	admins := registerActivityAdmin(t, f)
	create := scheduleBody(opensAt, "", "1", "1.5", "first")
	admins.check(t, f.adminID, routeAdminThursdayNext, "", "create", create, "not_recorded")
	if countActivityRows(t, f.store.DB(), "SELECT count(*) FROM thursday_periods") != 0 {
		t.Fatal("receipt check scheduled a period")
	}
	out := admins.call(t, f.adminID, http.MethodPut, routeAdminThursdayNext, "", "create", create, http.StatusOK)
	var first Period
	if err := json.Unmarshal(out, &first); err != nil {
		t.Fatal(err)
	}
	target := fmt.Sprintf(`"expected_period_id":%q,`, first.ID)
	edit := scheduleBody(opensAt, target, "1", "3", "edited")
	admins.check(t, f.adminID, routeAdminThursdayNext, "", "edit", edit, "not_recorded")
	if f.period(first.ID).revision != 1 {
		t.Fatal("receipt check modified the period")
	}
	admins.call(t, f.adminID, http.MethodPut, routeAdminThursdayNext, "", "edit", edit, http.StatusOK)
	f.clock.Store(opensAt)
	admins.check(t, f.adminID, routeAdminThursdayNext, "", "edit", edit, "applied")
	admins.check(t, f.adminID, routeAdminThursdayNext, "", "create", create, "applied")
	admins.call(t, f.adminID, http.MethodPost, routeAdminThursdayNext+"/status", "", "edit", scheduleBody(opensAt, "", "1", "3", "edited"), http.StatusConflict)
	if f.period(first.ID).revision != 2 {
		t.Fatal("checking an earlier receipt changed the schedule")
	}
}

// A real frozen payout is still pending until a deliberate resume.
func TestActivityControlReceiptNeverAdvancesSettlement(t *testing.T) {
	f, frozen, participant := frozenSinglePayout(t)
	admins := registerActivityAdmin(t, f)
	body := fmt.Sprintf(`{"expected_revision":"%d"}`, frozen.revision)
	const key = "settlement-resume"
	const payouts = `SELECT COUNT(*) FROM credit_operations WHERE kind='thursday_payout'`
	for range 2 {
		admins.check(t, f.adminID, routeAdminThursdayResume, frozen.id, key, body, "not_recorded")
		current := f.period(frozen.id)
		if current.revision != frozen.revision || current.state != PeriodStateSettling || countActivityRows(t, f.store.DB(), payouts) != 0 {
			t.Fatal("checking a missing receipt advanced settlement")
		}
		assertUserBalance(t, f.store.DB(), participant, "0")
		assertPoolBalance(t, f.store.DB(), frozen.currentPoolID, "1")
	}
	admins.call(t, f.adminID, http.MethodPost, routeAdminThursdayResume, frozen.id, key, body, http.StatusOK)
	for range 2 {
		admins.check(t, f.adminID, routeAdminThursdayResume, frozen.id, key, body, "applied")
	}
	other := "thu_AAAAAAAAAAAAAAAAAAAAAA"
	if frozen.id == other {
		other = "thu_BBBBBBBBBBBBBBBBBBBBBA"
	}
	admins.call(t, f.adminID, http.MethodPost, routeAdminThursdayResume+"/status", other, key, body, http.StatusConflict)
	admins.call(t, f.adminID, http.MethodPost, routeAdminThursdayResume+"/status", "bad", key, body, http.StatusNotFound)
	if countActivityRows(t, f.store.DB(), payouts) != 1 || f.period(frozen.id).state != PeriodStateSettled {
		t.Fatal("settlement was not completed once")
	}
	assertUserBalance(t, f.store.DB(), participant, "1")
	assertPoolBalance(t, f.store.DB(), frozen.currentPoolID, "0")
	assertReservedRows(t, f.store.DB(), "0")
	validateLedgerRecovery(t, f.store.DB())
}
