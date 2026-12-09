package ledger

import (
	"context"
	"database/sql"
	"errors"

	"github.com/waiting-here/NonbiriAPI/internal/db"
	"github.com/waiting-here/NonbiriAPI/internal/db/creditretention"
)

const DetailRetentionSeconds int64 = 30 * 24 * 60 * 60

type RetentionResult struct {
	Processed int
	More      bool
}

type retentionOperation struct {
	id, source, sourceID string
	seq, at              int64
	compacted            bool
}

// RetainDetails advances a contiguous opening balance and revisits older
// operations when a domain reference or a legal protection changes.
// Projection and deletion share SQLite's write transaction with settlement.
func RetainDetails(ctx context.Context, store *db.Store, now int64, limit int) (RetentionResult, error) {
	if ctx == nil || store == nil || !validUnix(now) || limit < 1 || limit > 100 {
		return RetentionResult{}, ErrInvalidPlan
	}
	return retainDetails(ctx, store.DB(), store.ReadDB(), now, limit)
}

func retainDetails(ctx context.Context, write, read *sql.DB, now int64, limit int) (RetentionResult, error) {
	var eligible, ready bool
	var through, projected int64
	err := read.QueryRowContext(ctx, `SELECT c.through_seq,a.last_ledger_seq,
 EXISTS(SELECT 1 FROM (SELECT created_at FROM credit_operations WHERE ledger_seq>c.through_seq AND ledger_seq<=a.last_ledger_seq ORDER BY ledger_seq LIMIT 1) WHERE created_at<=?),
 EXISTS(SELECT 1 FROM credit_retention_work WHERE hold_id IS NULL)
 FROM credit_compaction c JOIN economy_audit_checkpoint a ON a.id=1 WHERE c.id=1`, now-DetailRetentionSeconds).Scan(&through, &projected, &eligible, &ready)
	if err != nil {
		return RetentionResult{}, err
	}
	if through > projected {
		return RetentionResult{}, ErrInvariant
	}
	if !eligible && !ready {
		return RetentionResult{}, nil
	}
	tx, err := write.BeginTx(ctx, nil)
	if err != nil {
		return RetentionResult{}, err
	}
	defer tx.Rollback()
	var before int64
	err = tx.QueryRowContext(ctx, `SELECT through_seq,details_before FROM credit_compaction WHERE id=1`).Scan(&through, &before)
	if err != nil {
		return RetentionResult{}, err
	}
	if err = tx.QueryRowContext(ctx, `SELECT last_ledger_seq FROM economy_audit_checkpoint WHERE id=1`).Scan(&projected); err != nil {
		return RetentionResult{}, err
	}
	if through > projected {
		return RetentionResult{}, ErrInvariant
	}
	batch, err := retentionBatch(ctx, tx, `SELECT id,ledger_seq,created_at,source_type,source_id,compacted FROM credit_operations WHERE ledger_seq>? AND ledger_seq<=? ORDER BY ledger_seq LIMIT ?`, through, projected, limit)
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
	batch, err = retentionBatch(ctx, tx, `SELECT o.id,o.ledger_seq,o.created_at,o.source_type,o.source_id,o.compacted
 FROM credit_retention_work w JOIN credit_operations o ON o.ledger_seq=w.ledger_seq
 WHERE w.hold_id IS NULL ORDER BY w.ledger_seq LIMIT ?`, limit)
	if err != nil {
		return RetentionResult{}, err
	}
	for _, op := range batch {
		if op.seq > through {
			return RetentionResult{}, ErrInvariant
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM credit_retention_work WHERE ledger_seq=?", op.seq); err != nil {
			return RetentionResult{}, err
		}
		if err := compactOperation(ctx, tx, op); err != nil {
			return RetentionResult{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return RetentionResult{}, err
	}
	return RetentionResult{Processed: len(batch), More: len(batch) == limit}, nil
}

func retentionBatch(ctx context.Context, tx *sql.Tx, query string, args ...any) ([]retentionOperation, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var batch []retentionOperation
	for rows.Next() {
		var o retentionOperation
		if err := rows.Scan(&o.id, &o.seq, &o.at, &o.source, &o.sourceID, &o.compacted); err != nil {
			return nil, err
		}
		batch = append(batch, o)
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
	var referenced bool
	if err := tx.QueryRowContext(ctx, retainedOperationReferenceQuery, operation.id).Scan(&referenced); err != nil || referenced {
		return err
	}
	_, err = tx.ExecContext(ctx, `DELETE FROM credit_operations WHERE id=?`, operation.id)
	return err
}

var retainedOperationReferenceQuery = "SELECT " + creditretention.ReceiptReference("?1")

var typedRetentionSources = func() map[sourceType]creditretention.Source {
	m := make(map[sourceType]creditretention.Source, len(creditretention.Sources))
	for _, s := range creditretention.Sources {
		m[sourceType(s.Kind)] = s
	}
	return m
}()

func retentionSource(ctx context.Context, tx *sql.Tx, operation retentionOperation) (protected, exists bool, err error) {
	if sourceType(operation.source) != sourceOperation {
		rule, ok := typedRetentionSources[sourceType(operation.source)]
		if !ok {
			return false, false, ErrInvariant
		}

		err = tx.QueryRowContext(ctx, "SELECT "+rule.Active("")+" FROM "+rule.Table+" WHERE id=?", operation.sourceID).Scan(&protected)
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
	// Watch one actual legal protection and every relationship it uses. On
	// release or reassignment a fresh write snapshot can select another hold.
	var hold string
	var log, key sql.NullInt64
	var claim sql.NullString
	err = tx.QueryRowContext(ctx, `SELECT h.id,l.id,CASE WHEN l.logical_request_id=c.logical_request_id THEN c.id END,NULL
 FROM request_logs l JOIN legal_holds h ON h.object_kind='request_log' AND h.object_ref=CAST(l.id AS TEXT) AND h.state='active'
 LEFT JOIN dispatch_claims c ON c.id=?1
 WHERE l.logical_request_id=?1 OR l.logical_request_id=(SELECT logical_request_id FROM dispatch_claims WHERE id=?1)
 OR (?2='operation' AND l.logical_request_id='req_'||substr(?1,4))
 UNION ALL SELECT h.id,NULL,c.id,k.id FROM dispatch_claims c JOIN donation_keys k ON k.id=c.donation_key_id
 JOIN legal_holds h ON h.object_kind='donation' AND h.object_ref=CAST(k.donation_id AS TEXT) AND h.state='active' WHERE c.id=?1 LIMIT 1`, operation.sourceID, operation.source).Scan(&hold, &log, &claim, &key)
	if err == nil {
		_, err = tx.ExecContext(ctx, `INSERT INTO credit_retention_work(ledger_seq,hold_id,log_id,claim_id,donation_key_id) VALUES(?,?,?,?,?)`, operation.seq, hold, log, claim, key)
		return true, exists, err
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, exists, err
	}
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM fatfish_challenges WHERE ticket_operation_id=? AND terminal_at_ms IS NULL)`, operation.id).Scan(&protected)
	return
}
