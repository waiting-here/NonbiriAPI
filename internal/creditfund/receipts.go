// Package creditfund manages settled community fees and limited campaign
// budgets. All mutations share their caller's SQLite transaction.
package creditfund

import (
	"context"
	"database/sql"
	"errors"
)

var (
	ErrInvalid      = errors.New("invalid credit fund request")
	ErrInsufficient = errors.New("not enough uncommitted credit")
	ErrConflict     = errors.New("credit fund changed")
	ErrInvariant    = errors.New("inconsistent credit fund")
)

// AccrueTx belongs to the existing first successful completion of a logical
// request. The original charge remains the only user debit. Rolling it back
// also rolls back this counter. No identity or per-request record is added.
func AccrueTx(ctx context.Context, tx *sql.Tx, eligible, penalty, at int64) error {
	if eligible == 0 && penalty == 0 {
		return nil
	}
	if eligible < 0 || penalty < 0 {
		return ErrInvalid
	}
	return changed(tx.ExecContext(ctx, `UPDATE credit_fund
SET pending_milli=nbi_u128_add_milli(pending_milli,?),
    pending_penalty_milli=nbi_u128_add_milli(pending_penalty_milli,?),
    pending_since=CASE WHEN pending_count=0 THEN ? ELSE pending_since END,
    pending_count=pending_count+1
WHERE id=1`, eligible, penalty, at))
}

func changed(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrInvariant
	}
	return nil
}
