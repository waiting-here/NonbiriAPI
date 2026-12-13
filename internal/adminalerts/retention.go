package adminalerts

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/httpapi"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/managementlog"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
	"github.com/waiting-here/NonbiriAPI/internal/strictjson"
	"github.com/waiting-here/NonbiriAPI/internal/worker"
)

var errRetentionChanged = errors.New("retention checkpoint changed")

type MaintenanceStatus struct {
	Storage     *StorageStatus                `json:"storage,omitempty"`
	Headers     *observability.HeaderCapacity `json:"headers,omitempty"`
	Retention   *RetentionStatus              `json:"retention,omitempty"`
	Unavailable bool                          `json:"unavailable,omitempty"`
}

type RetentionStatus struct {
	Status        string                    `json:"status"`
	Revision      string                    `json:"revision,omitempty"`
	LastSuccessAt *int64                    `json:"last_success_at"`
	NextAttemptAt *int64                    `json:"next_attempt_at,omitempty"`
	Failures      []worker.RetentionFailure `json:"failures,omitempty"`
}

// Surface a block even if the original alert was resolved manually or expired.
// Loss of one optional diagnostic must not hide the other or the alert list.
func maintenanceStatus(ctx context.Context, tx *sql.Tx) *MaintenanceStatus {
	h, err := observability.HeaderCapacityTx(ctx, tx)
	m := &MaintenanceStatus{Headers: h, Unavailable: err != nil}
	c, err := worker.Load(ctx, tx, worker.RetentionKey)
	if errors.Is(err, sql.ErrNoRows) {
		return m // Before the first scheduled sweep.
	}
	if err != nil {
		m.Unavailable = true
		return m
	}
	failures, err := c.RetentionFailures()
	if err != nil {
		m.Unavailable = true
		return m
	}
	status := c.LifecycleStatus()
	r := &RetentionStatus{Status: status, LastSuccessAt: c.LastSuccessAt, Failures: failures}
	if status != "blocked" && status != "queued" {
		r.NextAttemptAt = &c.NextAttemptAt
	}
	if canResume(c) {
		r.Revision = strconv.FormatInt(c.Generation, 10)
	}
	m.Retention = r
	return m
}

func canResume(c worker.Checkpoint) bool {
	return c.WorkerKey == worker.RetentionKey && c.LastError == worker.ErrorInvariant &&
		(c.LifecycleStatus() == "blocked" || c.LifecycleStatus() == "partially_blocked")
}

func (api *httpAPI) resumeRetention(w http.ResponseWriter, req *http.Request, principal AdminPrincipal) {
	if !requireEmptyQuery(w, req) {
		return
	}
	body, err := httpapi.ReadBody(w, req, httpapi.BodyOptions{MaxBytes: maxResolveBodyBytes})
	if errors.Is(err, httpapi.ErrTooLarge) {
		httperr.WriteError(w, httperr.New(httperr.CodePayloadTooLarge, "request body is too large"))
		return
	}
	var wire struct {
		Revision string `json:"revision"`
	}
	if err != nil || strictjson.ValidateObject(body) != nil || httpapi.DecodeJSON(body, &wire) != nil || wire.Revision == "" {
		writeError(w, ErrInvalidRequest)
		return
	}
	if err := api.repository.resumeRetention(req.Context(), principal.UserID, wire.Revision); err != nil {
		writeError(w, err)
		return
	}
	httperr.WriteJSON(w, http.StatusAccepted, map[string]string{"status": "queued"})
}

func (r *Repository) resumeRetention(ctx context.Context, adminID int64, revision string) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	tx, err := r.beginAuthorized(ctx, adminID, false)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	c, err := worker.Load(ctx, tx, worker.RetentionKey)
	if errors.Is(err, sql.ErrNoRows) {
		return errRetentionChanged
	}
	if err != nil {
		return err
	}
	if !canResume(c) || revision != strconv.FormatInt(c.Generation, 10) {
		return errRetentionChanged
	}
	if _, err := c.RetentionFailures(); err != nil {
		return err
	}
	// Queue one pass. Preserve the failure, attempts, and last known success
	// until the normal worker has actually completed the work.
	next := c
	next.NextAttemptAt = 0
	next.Generation++
	now, err := r.nowUnix()
	if err != nil {
		return err
	}
	next.UpdatedAt = max(c.UpdatedAt, now)
	ok, err := worker.CompareAndSet(ctx, tx, c, next)
	if err != nil {
		return err
	}
	if !ok {
		return errRetentionChanged
	}
	managementlog.SetResult(ctx, managementlog.Result{Outcome: managementlog.Accepted, Items: []managementlog.Item{{
		Action: "resume", TargetKind: "worker_checkpoint", TargetID: worker.RetentionKey, Outcome: managementlog.Accepted,
	}}})
	if err := managementlog.RecordContextTx(ctx, tx); err != nil {
		return err
	}
	return tx.Commit()
}
