package claim

import (
	"context"
	"database/sql"
	"fmt"
	"sync"

	"github.com/waiting-here/NonbiriAPI/internal/ledger"
)

// TerminalRetention runs after expired request logs and ledger entries. The
// cursor is only a hint for this pass, never an eligibility decision. Every
// new cutoff (including after a restart) revisits any protected requests.
type TerminalRetention struct {
	mu           sync.Mutex
	now, at, row int64
}

type RetentionPage struct {
	Scanned, Deleted int
	More             bool
}

// Use the index's rowid suffix to page through a busy second without writing
// another copy of every request ID. No rowid survives a shutdown or repack.
const terminalPage = `SELECT terminal_at,rowid FROM logical_requests INDEXED BY idx_logical_requests_retention
 WHERE state='terminal' AND (terminal_at,rowid)>(?1,?2) AND terminal_at<=?3
 ORDER BY terminal_at,rowid LIMIT ?4`

// Never use the absence of a log alone as evidence of settlement. A request
// may have several upstream attempts, a donor on hold, or a later ledger
// sequence waiting for projection. Keep the whole group until all can go.
// The physical key still folds late results after a member ends. The
// service streaks and both trial gates stop advancing at ended_at. A disabled
// member or use can resume, so only a permanent end releases those blockers.
// The request and attempt receipts have their own 400-day TTL.
const deleteTerminalPage = `DELETE FROM logical_requests WHERE rowid IN (
 SELECT r.rowid FROM logical_requests r INDEXED BY idx_logical_requests_retention
 WHERE r.state='terminal' AND (r.terminal_at,r.rowid)>(?1,?2) AND (r.terminal_at,r.rowid)<=(?3,?4)
 AND r.accounting_state<>'reserved' AND r.ledger_rows_remaining=zeroblob(16)
 AND NOT EXISTS(SELECT 1 FROM request_logs WHERE logical_request_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM charity_reservations WHERE logical_request_id=r.id
     AND (state IN ('reserved','dispatched') OR finalized_at IS NULL OR finalized_at>?5))
 AND NOT EXISTS(SELECT 1 FROM credit_operations WHERE source_type='logical_request' AND source_id=r.id AND compacted=0)
 AND NOT EXISTS(
  SELECT 1 FROM dispatch_claims c WHERE c.logical_request_id=r.id AND (
   c.state IN ('claimed','dispatched') OR c.donor_reward_state='pending' OR c.terminal_at>?5
   OR EXISTS(SELECT 1 FROM credit_operations WHERE source_type='dispatch_claim' AND source_id=c.id AND compacted=0)
   OR EXISTS(SELECT 1 FROM donation_quota_receipts WHERE claim_id=c.id AND state<>'settled')
   OR EXISTS(SELECT 1 FROM donation_key_backoffs b JOIN donation_keys k ON k.id=b.donation_key_id
     WHERE b.trial_claim_id=c.id AND k.ended_at IS NULL)
   OR EXISTS(SELECT 1 FROM donation_service_health h JOIN donation_uses u ON u.id=h.use_id
     JOIN donation_keys k ON k.id=u.donation_key_id
     WHERE h.trial_claim_id=c.id AND k.ended_at IS NULL)
   OR EXISTS(SELECT 1 FROM donation_keys k JOIN legal_holds h ON h.object_kind='donation'
     AND h.object_ref=CAST(k.donation_id AS TEXT) AND h.state='active' WHERE k.id=c.donation_key_id)
   OR EXISTS(SELECT 1 FROM donation_usage_reservations u LEFT JOIN donation_keys k ON k.id=u.donation_key_id
     WHERE u.claim_id=c.id AND (u.state='reserved' OR u.finalized_at IS NULL OR u.finalized_at>?5
       OR (u.streak_generation=k.streak_generation AND u.claim_seq>=k.next_fold_seq)))
   OR EXISTS(SELECT 1 FROM dispatch_service_health m JOIN donation_service_health h ON h.id=m.health_id
     JOIN donation_uses u ON u.id=h.use_id JOIN donation_keys k ON k.id=u.donation_key_id
     WHERE m.claim_id=c.id AND k.ended_at IS NULL
       AND m.streak_generation=h.streak_generation AND m.claim_seq>=h.next_fold_seq)
  )
 )
)`

// Retain gives each candidate one turn, even when a held request sorts first.
// The only durable progress is the deletion itself and the existing ledger
// recheck queue, which is filled by triggers in the same transaction.
func (s *TerminalRetention) Retain(ctx context.Context, write *sql.DB, now int64, limit int) (RetentionPage, error) {
	if s == nil || ctx == nil || write == nil || now < 0 || now > maxUnixSecond || limit < 1 || limit > 100 {
		return RetentionPage{}, ErrInvalidInput
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.now != now {
		s.now, s.at, s.row = now, -1, 0
	}
	tx, err := write.BeginTx(ctx, nil)
	if err != nil {
		return RetentionPage{}, err
	}
	defer tx.Rollback()
	cutoff := now - ledger.DetailRetentionSeconds
	rows, err := tx.QueryContext(ctx, terminalPage, s.at, s.row, cutoff, limit)
	if err != nil {
		return RetentionPage{}, fmt.Errorf("claim: list expired requests: %w", err)
	}
	defer rows.Close()
	var at, row int64
	var page RetentionPage
	for rows.Next() {
		if err := rows.Scan(&at, &row); err != nil {
			return RetentionPage{}, err
		}
		page.Scanned++
	}
	if err := rows.Err(); err != nil {
		return RetentionPage{}, err
	}
	if page.Scanned == 0 {
		s.now, s.at, s.row = 0, 0, 0
		return page, nil
	}
	res, err := tx.ExecContext(ctx, deleteTerminalPage, s.at, s.row, at, row, cutoff)
	if err != nil {
		return RetentionPage{}, fmt.Errorf("claim: retire settled requests: %w", err)
	}
	count, err := res.RowsAffected()
	if err != nil {
		return RetentionPage{}, err
	}
	if count < 0 || count > int64(page.Scanned) {
		return RetentionPage{}, ErrInvariant
	}
	if err = tx.Commit(); err != nil {
		return RetentionPage{}, err
	}
	page.Deleted = int(count)
	// A deletion may just have made the last compacted ledger header
	// disposable. Always give the ledger another turn before finishing.
	page.More = page.Scanned == limit || count > 0
	if page.More {
		s.at, s.row = at, row
	} else {
		s.now, s.at, s.row = 0, 0, 0
	}
	return page, nil
}
