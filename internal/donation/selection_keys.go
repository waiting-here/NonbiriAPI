package donation

import (
	"context"
	"database/sql"
)

// A key belongs to a fixed donation. Use the same range for the initial
// high-water mark and each candidate page. Zero denotes the site-wide range.
func selectionMaxKeyIDTx(ctx context.Context, tx *sql.Tx, donationID int64) (int64, error) {
	var maximum int64
	var err error
	if donationID == 0 {
		err = tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(id),0) FROM donation_keys`).Scan(&maximum)
	} else {
		err = tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(id),0) FROM donation_keys WHERE donation_id=?`, donationID).Scan(&maximum)
	}
	return maximum, err
}

// Apply the budget before mutable eligibility and permission filters. Cursors
// issued with a site-wide maximum still bound a single donation correctly.
func selectionKeyIDsTx(ctx context.Context, tx *sql.Tx, donationID, after, maximum int64, limit int) ([]int64, error) {
	var rows *sql.Rows
	var err error
	if donationID == 0 {
		rows, err = tx.QueryContext(ctx, `SELECT id FROM donation_keys WHERE id>? AND id<=? ORDER BY id LIMIT ?`, after, maximum, limit)
	} else {
		rows, err = tx.QueryContext(ctx, `SELECT id FROM donation_keys WHERE donation_id=? AND id>? AND id<=? ORDER BY id LIMIT ?`, donationID, after, maximum, limit)
	}
	if err != nil {
		return nil, err
	}
	return scanIDs(rows)
}
