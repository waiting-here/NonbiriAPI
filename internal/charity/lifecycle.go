package charity

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/waiting-here/NonbiriAPI/internal/claim"
	"github.com/waiting-here/NonbiriAPI/internal/donationquota"
	"github.com/waiting-here/NonbiriAPI/internal/sessionheader"
)

// A positive probe only requests a writer. CleanupTx rechecks all predicates,
// including active header uses and unfinished quota receipts.
func (s *Service) cleanupDue(ctx context.Context, now int64) (bool, error) {
	read, err := s.readDB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return false, err
	}
	defer read.Rollback()
	var due bool
	cutoff := now - terminalRetention
	err = read.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM charity_header_sessions WHERE expires_at<=?)
 OR EXISTS(SELECT 1 FROM personal_header_sessions WHERE expires_at<=?)
 OR EXISTS(SELECT 1 FROM donation_usage_reservations INDEXED BY idx_donation_usage_retention WHERE state IN ('committed','released') AND finalized_at<=?)
 OR EXISTS(SELECT 1 FROM charity_reservations INDEXED BY idx_charity_reservations_retention WHERE state IN ('committed','released') AND finalized_at<=?)`, now, now, cutoff, cutoff).Scan(&due)
	if err != nil || due {
		return due, err
	}
	return donationquota.CleanupDue(ctx, read, now)
}

// CleanupTx performs one bounded terminal-reservation cleanup batch in the
// caller-owned transaction. In-flight rows are never age-deleted.
func (s *Service) CleanupTx(ctx context.Context, tx *sql.Tx, decisionNow int64, limit int) (int, error) {
	if s == nil || ctx == nil || tx == nil || !validTime(decisionNow) || limit < 1 || limit > 100 {
		return 0, claim.ErrInvalidInput
	}
	sessionCount, err := sessionheader.Cleanup(ctx, tx, decisionNow, limit)
	if err != nil {
		return 0, err
	}
	if sessionCount == limit {
		return sessionCount, nil
	}
	limit -= sessionCount
	quotaCount, err := donationquota.Cleanup(ctx, tx, decisionNow, limit)
	if err != nil {
		return 0, err
	}
	if quotaCount == limit {
		return sessionCount + quotaCount, nil
	}
	limit -= quotaCount
	cutoff := decisionNow - terminalRetention
	result, err := tx.ExecContext(ctx, cleanupUsageReservationsSQL, cutoff, limit)
	if err != nil {
		return 0, fmt.Errorf("charity: delete terminal usage: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return 0, fmt.Errorf("charity: count cleanup: %w", err)
	}
	remaining := int64(limit) - count
	if remaining > 0 {
		result, err = tx.ExecContext(ctx, cleanupRequestReservationsSQL, cutoff, remaining)
		if err != nil {
			return 0, fmt.Errorf("charity: delete terminal request reservations: %w", err)
		}
		requestCount, err := result.RowsAffected()
		if err != nil {
			return 0, fmt.Errorf("charity: count request cleanup: %w", err)
		}
		count += requestCount
	}
	return sessionCount + quotaCount + int(count), nil
}

// Pin the ordered expiry scan: the state index can otherwise scan all retained
// terminal requests before sorting, even when no record has expired.
const cleanupUsageReservationsSQL = `DELETE FROM donation_usage_reservations WHERE rowid IN (
SELECT rowid FROM donation_usage_reservations INDEXED BY idx_donation_usage_retention
WHERE state IN ('committed','released') AND finalized_at<=? ORDER BY finalized_at,rowid LIMIT ?)`

const cleanupRequestReservationsSQL = `DELETE FROM charity_reservations WHERE id IN (
SELECT id FROM charity_reservations INDEXED BY idx_charity_reservations_retention
WHERE state IN ('committed','released') AND finalized_at<=? ORDER BY finalized_at,id LIMIT ?)`
