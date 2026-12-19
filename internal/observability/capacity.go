package observability

import (
	"context"
	"database/sql"
	"strconv"
)

type RawCapacity struct {
	Headers            *HeaderCapacity `json:"headers,omitempty"`
	HeadersUnavailable bool            `json:"headers_unavailable,omitempty"`
	BudgetBytes        int64           `json:"budget_bytes"`
	UsedBytes          int64           `json:"used_bytes"`
	CapacityOmissions  int64           `json:"capacity_omissions"`
	Unavailable        int64           `json:"unavailable"`
	CurrentMissing     int64           `json:"current_missing"`
}

type HeaderCapacity struct {
	BudgetBytes    int64 `json:"budget_bytes"`
	UsedBytes      int64 `json:"used_bytes"`
	RemainingBytes int64 `json:"remaining_bytes"`
	NearLimit      bool  `json:"near_limit"`
}

// HeaderCapacityTx reads the counter maintained by the insert/delete triggers.
// A budget reduction can put existing records over the new limit.
func HeaderCapacityTx(ctx context.Context, tx *sql.Tx) (*HeaderCapacity, error) {
	var h HeaderCapacity
	var mib int64
	err := tx.QueryRowContext(ctx, `SELECT c.value,s.header_bytes
FROM observability_state s JOIN site_config c ON c.key='request_header_budget_mib'
WHERE s.id=1`).Scan(&mib, &h.UsedBytes)
	if err != nil {
		return nil, err
	}
	if mib < 1 || mib > 65536 || h.UsedBytes < 0 {
		return nil, ErrUnavailable
	}
	h.BudgetBytes = mib << 20
	h.RemainingBytes = max(0, h.BudgetBytes-h.UsedBytes)
	h.NearLimit = h.RemainingBytes <= h.BudgetBytes/10
	return &h, nil
}

// Starting at the expiry index reads every live payload row even when none
// are missing. Only missing events need their current owners and dates checked.
const currentMissingQuery = `SELECT COUNT(*)
 FROM request_error_bodies e INDEXED BY idx_request_errors_missing` + diagnosticSubjects + `
 WHERE e.save_state<>'saved' AND ` + diagnosticLive + " AND e.created_at>=?"

// RawCapacityTx is a management-only projection of logical payload bytes. It
// deliberately does not present SQLite pages, indices or WAL as blob usage.
func RawCapacityTx(ctx context.Context, tx *sql.Tx, now int64) (RawCapacity, error) {
	var value RawCapacity
	var configured string
	err := tx.QueryRowContext(ctx, `SELECT (SELECT value FROM site_config WHERE key='request_error_body_budget_mib'),raw_body_bytes,raw_capacity_omissions,raw_unavailable FROM observability_state WHERE id=1`).Scan(&configured, &value.UsedBytes, &value.CapacityOmissions, &value.Unavailable)
	if err != nil {
		return value, err
	}
	budget, err := strconv.ParseInt(configured, 10, 64)
	if err != nil || budget < 1 || budget > 65536 {
		return value, ErrUnavailable
	}
	value.BudgetBytes = budget * (1 << 20)
	value.Headers, err = HeaderCapacityTx(ctx, tx)
	value.HeadersUnavailable = err != nil
	cutoff := now - RetentionSeconds
	err = tx.QueryRowContext(ctx, currentMissingQuery, now, cutoff, cutoff, cutoff, cutoff+1).Scan(&value.CurrentMissing)
	return value, err
}
