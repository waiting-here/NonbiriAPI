package ledger

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/db"
)

const DetailRetentionSeconds int64 = 30 * 24 * 60 * 60

type RetentionResult struct {
	Processed int
	More      bool
}

type retentionOperation struct {
	id, source, sourceID  string
	seq, at               int64
	compacted, referenced bool
}

// RetainDetails advances a contiguous opening balance, then revisits older
// protected operations and referenced receipts once per maintenance pass.
// Projection and deletion share SQLite's write transaction with settlement.
func RetainDetails(ctx context.Context, store *db.Store, now int64, limit int) (RetentionResult, error) {
	if ctx == nil || store == nil || !validUnix(now) || limit < 1 || limit > 100 {
		return RetentionResult{}, ErrInvalidPlan
	}
	result, handled, err := advanceRetainedPage(ctx, store, now, limit)
	if handled || err != nil {
		return result, err
	}
	tx, err := store.DB().BeginTx(ctx, nil)
	if err != nil {
		return RetentionResult{}, err
	}
	defer tx.Rollback()
	var through, before, sweepAt, sweepAfter, projected int64
	err = tx.QueryRowContext(ctx, `SELECT through_seq,details_before,sweep_at,sweep_after_seq FROM credit_compaction WHERE id=1`).Scan(&through, &before, &sweepAt, &sweepAfter)
	if err != nil {
		return RetentionResult{}, err
	}
	if err = tx.QueryRowContext(ctx, `SELECT last_ledger_seq FROM economy_audit_checkpoint WHERE id=1`).Scan(&projected); err != nil {
		return RetentionResult{}, err
	}
	if through > projected {
		return RetentionResult{}, ErrInvariant
	}
	batch, err := retentionBatch(ctx, tx, through, projected, limit, false)
	if err != nil {
		return RetentionResult{}, err
	}
	cutoff := now - DetailRetentionSeconds
	count := 0
	for _, operation := range batch {
		if operation.at > cutoff {
			break
		}
		if operation.seq != through+1 || operation.compacted {
			return RetentionResult{}, ErrInvariant
		}
		through = operation.seq
		before = max(before, operation.at+1)
		count++
	}
	if count > 0 {
		// The compaction triggers check this watermark. It rolls back with
		// the balances and details if any operation in the batch fails.
		if _, err = tx.ExecContext(ctx, `UPDATE credit_compaction SET through_seq=?,details_before=? WHERE id=1`, through, before); err != nil {
			return RetentionResult{}, err
		}
		balances := make(map[int64]Amount)
		for _, operation := range batch[:count] {
			result, err := loadResult(ctx, tx, operation.id)
			if err != nil {
				return RetentionResult{}, err
			}
			if err = addOpeningBalances(ctx, tx, balances, result); err != nil {
				return RetentionResult{}, err
			}
			if err = compactOperation(ctx, tx, operation); err != nil {
				return RetentionResult{}, err
			}
		}
		for id, balance := range balances {
			if _, err = tx.ExecContext(ctx, `INSERT INTO credit_opening_balances(account_id,balance_sign,balance_mag) VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE SET balance_sign=excluded.balance_sign,balance_mag=excluded.balance_mag`, id, balance.Sign(), db.EncodeU128(balance.value.Mag)); err != nil {
				return RetentionResult{}, err
			}
		}
		if err = tx.Commit(); err != nil {
			return RetentionResult{}, err
		}
		return RetentionResult{Processed: count, More: true}, nil
	}
	if sweepAt != now {
		sweepAfter = 0
	}
	batch, err = retentionBatch(ctx, tx, sweepAfter, through, limit, true)
	if err != nil {
		return RetentionResult{}, err
	}
	for _, operation := range batch {
		if err = compactOperation(ctx, tx, operation); err != nil {
			return RetentionResult{}, err
		}
		sweepAfter = operation.seq
	}
	if _, err = tx.ExecContext(ctx, `UPDATE credit_compaction SET sweep_at=?,sweep_after_seq=? WHERE id=1`, now, sweepAfter); err != nil {
		return RetentionResult{}, err
	}
	if err = tx.Commit(); err != nil {
		return RetentionResult{}, err
	}
	return RetentionResult{Processed: len(batch), More: len(batch) == limit}, nil
}

// Skip immutable headers while they still have a domain reference in the read
// snapshot. If that reference later expires, the next sweep revisits the header.
// Any operation that could change money or remove history uses the writer path.
func advanceRetainedPage(ctx context.Context, store *db.Store, now int64, limit int) (RetentionResult, bool, error) {
	tx, err := store.ReadDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return RetentionResult{}, false, err
	}
	defer tx.Rollback()
	var through, projected, at, after int64
	var next sql.NullInt64
	err = tx.QueryRowContext(ctx, `SELECT c.through_seq,a.last_ledger_seq,c.sweep_at,c.sweep_after_seq,
 (SELECT created_at FROM credit_operations WHERE ledger_seq>c.through_seq AND ledger_seq<=a.last_ledger_seq ORDER BY ledger_seq LIMIT 1)
 FROM credit_compaction c JOIN economy_audit_checkpoint a ON a.id=1 WHERE c.id=1`).Scan(&through, &projected, &at, &after, &next)
	if err != nil || through > projected || next.Valid && next.Int64 <= now-DetailRetentionSeconds {
		return RetentionResult{}, false, err
	}
	cursor := after
	if at != now {
		cursor = 0
	}
	if cursor == through {
		return RetentionResult{}, true, nil
	}
	var count int
	var last int64
	var retained bool
	if err := tx.QueryRowContext(ctx, retainedPageQuery, cursor, through, limit).Scan(&count, &last, &retained); err != nil || !retained {
		return RetentionResult{}, false, err
	}
	if count == 0 {
		return RetentionResult{}, true, nil
	}
	if err := tx.Rollback(); err != nil {
		return RetentionResult{}, false, err
	}
	write, err := store.DB().ExecContext(ctx, `UPDATE credit_compaction SET sweep_at=?,sweep_after_seq=?
 WHERE id=1 AND through_seq=? AND sweep_at=? AND sweep_after_seq=?`, now, last, through, at, after)
	if err != nil {
		return RetentionResult{}, false, err
	}
	changed, err := write.RowsAffected()
	return RetentionResult{Processed: count, More: count == limit}, changed == 1, err
}

func retentionBatch(ctx context.Context, tx *sql.Tx, after, through int64, limit int, sweep bool) ([]retentionOperation, error) {
	if after == through {
		return nil, nil
	}
	reference := "0"
	if sweep {
		reference = sweepReceiptReference
	}
	rows, err := tx.QueryContext(ctx, `SELECT id,ledger_seq,created_at,source_type,source_id,compacted,`+reference+` FROM credit_operations AS o WHERE ledger_seq>? AND ledger_seq<=? ORDER BY ledger_seq LIMIT ?`, after, through, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	batch := make([]retentionOperation, 0, limit)
	for rows.Next() {
		var operation retentionOperation
		if err := rows.Scan(&operation.id, &operation.seq, &operation.at, &operation.source, &operation.sourceID, &operation.compacted, &operation.referenced); err != nil {
			return nil, err
		}
		batch = append(batch, operation)
	}
	return batch, rows.Err()
}

func addOpeningBalances(ctx context.Context, tx *sql.Tx, balances map[int64]Amount, operation Result) error {
	for _, entry := range operation.Entries {
		if entry.AccountID == 0 {
			continue
		}
		balance, seen := balances[entry.AccountID]
		if !seen {
			var sign int
			var raw []byte
			err := tx.QueryRowContext(ctx, `SELECT balance_sign,balance_mag FROM credit_opening_balances WHERE account_id=?`, entry.AccountID).Scan(&sign, &raw)
			if err == nil {
				balance, err = amountFromParts(sign, raw)
			}
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
		}
		balance, err := addAmounts(balance, entry.Delta)
		if err != nil {
			return err
		}
		if entry.BalanceAfter != nil && balance.Big().Cmp(entry.BalanceAfter.Big()) != 0 {
			return ErrInvariant
		}
		balances[entry.AccountID] = balance
	}
	return nil
}

func compactOperation(ctx context.Context, tx *sql.Tx, operation retentionOperation) error {
	// Its details are already gone. A domain receipt in this write snapshot
	// still needs the header, regardless of the source or any additional hold.
	if operation.compacted && operation.referenced {
		return nil
	}
	protected, sourceExists, err := retentionSource(ctx, tx, operation)
	if err != nil || protected {
		return err
	}
	if !operation.compacted {
		_, err = tx.ExecContext(ctx, `UPDATE credit_operations SET compacted=1,actor_user_id=NULL,donation_credit_user_id=NULL,donation_credit_delta_sign=0,donation_credit_delta_mag=zeroblob(16),donation_credit_after=NULL,reason=NULL WHERE id=?`, operation.id)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `DELETE FROM credit_entries WHERE operation_id=?`, operation.id); err != nil {
			return err
		}
	}
	if sourceExists {
		return nil
	}
	if !operation.compacted || sourceType(operation.source) != sourceOperation {
		var referenced bool
		if err := tx.QueryRowContext(ctx, retainedOperationReferenceQuery, operation.id).Scan(&referenced); err != nil || referenced {
			return err
		}
	}
	_, err = tx.ExecContext(ctx, `DELETE FROM credit_operations WHERE id=?`, operation.id)
	return err
}

// These references preserve existing domain receipts, including older fields
// that intentionally do not have foreign keys. They retain no ledger lines.
var retainedOperationReferences = [][2]string{
	{"checkins", "operation_id"}, {"welfare_claims", "operation_id"}, {"game_checkins", "operation_id"},
	{"game_onboarding_completions", "operation_id"}, {"activity_loans", "operation_id"},
	{"game_fishing_batches", "operation_id"}, {"game_linklink_sessions", "operation_id"},
	{"game_rps_queue", "reservation_operation_id"}, {"game_rps_sessions", "terminal_operation_id"},
	{"game_duel_queue", "reservation_operation_id"}, {"game_duel_sessions", "terminal_operation_id"},
	{"game_blackjack_payments", "reserve_operation_id"}, {"game_blackjack_payments", "terminal_operation_id"},
	{"abuse_actions", "operation_id"}, {"image_activity_tasks", "reserve_operation_id"}, {"image_activity_tasks", "terminal_operation_id"},
	{"activity_exchange_receipts", "operation_id"}, {"inactivity_runs", "ledger_operation_id"},
	{"fatfish_challenges", "ticket_operation_id"}, {"fatfish_challenges", "refund_operation_id"},
	{"fatfish_progress", "unlock_operation_id"}, {"fatfish_reward_claims", "operation_id"}, {"fatfish_financial_receipts", "operation_id"},
	{"gacha_operations", "credit_operation_id"},
	{"lake_notes_entitlements", "ledger_operation_id"}, {"lake_notes_exchange_receipts", "ledger_operation_id"},
}

func receiptReference(id string) string {
	parts := make([]string, 0, len(retainedOperationReferences))
	for _, ref := range retainedOperationReferences {
		parts = append(parts, fmt.Sprintf("SELECT 1 FROM %s WHERE %s=%s", ref[0], ref[1], id))
	}
	return "EXISTS(" + strings.Join(parts, " UNION ALL ") + ")"
}

var retainedOperationReferenceQuery = "SELECT " + receiptReference("?1")

// A typed source has its own indexed lookup and can retain the header by
// itself. Check those sources first, especially for older request traffic.
var sweepReceiptReference = "CASE WHEN o.compacted=1 AND o.source_type='operation' THEN " + receiptReference("o.id") + " ELSE 0 END"

var typedRetentionSources = map[sourceType]struct{ table, active string }{
	sourceLogicalRequest:   {"logical_requests", "state IN ('accepted','running') OR ledger_rows_remaining<>zeroblob(16)"},
	sourceDispatchClaim:    {"dispatch_claims", "state IN ('claimed','dispatched') OR donor_reward_state='pending'"},
	sourcePeriod:           {"thursday_periods", "state IN ('configured','open','settling','configuration_error')"},
	sourceFishingBatch:     {"game_fishing_batches", "state='reserved'"},
	sourceLinkLinkSession:  {"game_linklink_sessions", "state='active'"},
	sourceRPSQueue:         {"game_rps_queue", "1"},
	sourceRPSSession:       {"game_rps_sessions", "1"},
	sourceDuelQueue:        {"game_duel_queue", "1"},
	sourceCatchSession:     {"game_catch_sessions", "status IN ('playing','paused')"},
	sourceBlueWhaleSession: {"game_bluewhale_sessions", "status IN ('playing','sealed')"},
	sourceDuelSession:      {"game_duel_sessions", "state='active'"},
	sourceBlackjackPayment: {"game_blackjack_payments", "state='reserved'"},
	sourceImageTask:        {"image_activity_tasks", "finance_state='reserved'"},
}

var retainedPageQuery = buildRetainedPageQuery()

// LIMIT selects the ledger slice before any source lookup. Only the matching
// source arm is probed. One row returns the cursor and all-retained decision.
func buildRetainedPageQuery() string {
	var query strings.Builder
	query.WriteString("SELECT COUNT(*),COALESCE(MAX(ledger_seq),0),COALESCE(MIN(CASE WHEN compacted=0 THEN 0 ELSE CASE source_type WHEN 'operation' THEN ")
	query.WriteString(receiptReference("o.id"))
	for _, kind := range slices.Sorted(maps.Keys(typedRetentionSources)) {
		fmt.Fprintf(&query, " WHEN '%s' THEN EXISTS(SELECT 1 FROM %s WHERE id=o.source_id)", kind, typedRetentionSources[kind].table)
	}
	query.WriteString(` ELSE 0 END END),1) FROM
 (SELECT ledger_seq,id,source_type,source_id,compacted FROM credit_operations WHERE ledger_seq>? AND ledger_seq<=? ORDER BY ledger_seq LIMIT ?) o`)
	return query.String()
}

func retentionSource(ctx context.Context, tx *sql.Tx, operation retentionOperation) (protected, exists bool, err error) {
	if sourceType(operation.source) != sourceOperation {
		rule, ok := typedRetentionSources[sourceType(operation.source)]
		if !ok {
			return false, false, ErrInvariant
		}

		err = tx.QueryRowContext(ctx, "SELECT "+rule.active+" FROM "+rule.table+" WHERE id=?", operation.sourceID).Scan(&protected)
		if err == nil {
			exists = true
			if operation.compacted {
				return
			}
		} else if errors.Is(err, sql.ErrNoRows) {
			err = nil
		}
		if err != nil || protected {
			return
		}
	}
	// A request hold protects its full financial evidence, and a donation hold
	// protects the associated donor reward until the hold ends.
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(
 SELECT 1 FROM request_logs l JOIN legal_holds h ON h.object_kind='request_log' AND h.object_ref=CAST(l.id AS TEXT) AND h.state='active'
 WHERE l.logical_request_id=?1 OR l.logical_request_id=(SELECT logical_request_id FROM dispatch_claims WHERE id=?1)
 OR (?2='operation' AND l.logical_request_id='req_'||substr(?1,4)))
 OR EXISTS(SELECT 1 FROM dispatch_claims c JOIN donation_keys k ON k.id=c.donation_key_id
 JOIN legal_holds h ON h.object_kind='donation' AND h.object_ref=CAST(k.donation_id AS TEXT) AND h.state='active' WHERE c.id=?1)
 OR EXISTS(SELECT 1 FROM fatfish_challenges WHERE ticket_operation_id=?3 AND terminal_at_ms IS NULL)`, operation.sourceID, operation.source, operation.id).Scan(&protected)
	return
}
