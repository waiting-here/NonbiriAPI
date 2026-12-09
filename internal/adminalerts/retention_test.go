package adminalerts

import (
	"net/http"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/authz"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/worker"
)

func TestResumeRetentionIsAuthorizedVersionedAndIndependentOfResolution(t *testing.T) {
	e := newAlertTestEnvironment(t)
	db := e.store.DB()
	if _, err := db.Exec(`INSERT INTO worker_checkpoints(worker_key,cursor_text,generation,attempt_count,next_attempt_at,last_error_class,updated_at,last_success_at)
	VALUES(?, '',9,3,253402300799,'invariant_violation',?,?),
	('lifecycle_recovery_v1','',1,3,253402300799,'invariant_violation',?,?)`, worker.RetentionKey, alertTestNow-20, alertTestNow-100, alertTestNow-20, alertTestNow-100); err != nil {
		t.Fatal(err)
	}
	id := e.seedAlert(t, string(KindWorkerCheckpointFailed), "past incident", worker.RetentionKey, nil, alertTestNow-20, true)
	read := func() *RetentionStatus {
		t.Helper()
		page := decodeAlertPage(t, invokeAlertHandler(t, e.handler(t, http.MethodGet, routeAlerts), http.MethodGet, routeAlerts+"?page=1&resolved=false", nil, "", e.adminID, nil))
		if len(page.Data) != 0 || page.Maintenance == nil || page.Maintenance.Retention == nil {
			t.Fatalf("hidden retention status: %+v", page)
		}
		return page.Maintenance.Retention
	}
	r := read()
	if r.Status != "blocked" || r.Revision != "9" || r.NextAttemptAt != nil {
		t.Fatal(r)
	}
	d, err := e.repository.GetDetail(t.Context(), e.adminID, id)
	if err != nil || d.Targets[0].Status != "blocked" || d.CurrentState[1].Value != "blocked" {
		t.Fatalf("%+v, %v", d, err)
	}
	post := e.handler(t, http.MethodPost, routeResumeRetention)
	invoke := func(body string, want int, code string) {
		t.Helper()
		resp := invokeAlertHandler(t, post, http.MethodPost, routeResumeRetention, stringBody(body), "", e.adminID, nil)
		if code != "" {
			requireErrorCode(t, resp, want, code)
			return
		}
		if resp.Code != want {
			t.Fatalf("status %d: %s", resp.Code, resp.Body.String())
		}
	}
	const body = `{"revision":"9"}`
	invoke(`{"revision":"9","worker":"lifecycle_recovery_v1"}`, 400, httperr.CodeInvalidRequest)
	invoke(`{"revision":"8"}`, 409, httperr.CodeConflict)
	e.authorizer.forced = authz.ErrForbidden
	invoke(body, 403, httperr.CodeForbidden)
	e.authorizer.forced = nil
	invoke(body, 202, "")
	invoke(body, 409, httperr.CodeConflict)
	if v := read(); v.Status != "queued" || v.Revision != "" {
		t.Fatal(v)
	}
	c, err := worker.Load(t.Context(), db, worker.RetentionKey)
	if err != nil || c.AttemptCount != 3 || c.Generation != 10 || c.LastError != worker.ErrorInvariant || c.NextAttemptAt != 0 || c.LastSuccessAt == nil || *c.LastSuccessAt != alertTestNow-100 {
		t.Fatal(c, err)
	}
	other, err := worker.Load(t.Context(), db, "lifecycle_recovery_v1")
	if err != nil || other.NextAttemptAt != maxUnixSecond {
		t.Fatal(other, err)
	}
	if _, err := db.Exec("UPDATE worker_checkpoints SET last_error_class='db_busy',next_attempt_at=? WHERE worker_key=?", alertTestNow+30, worker.RetentionKey); err != nil {
		t.Fatal(err)
	}
	invoke(`{"revision":"10"}`, 409, httperr.CodeConflict)
}
