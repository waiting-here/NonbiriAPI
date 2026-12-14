package economyaudit

import (
	"context"
	"database/sql"
)

const (
	operationPageRows   = 101 // Include one lookahead row for the next-page cursor.
	operationProbeStep  = 256
	operationProbeLimit = 4 * operationProbeStep
)

// Stream a bounded sequence slice for one asset. The sequence index puts the
// newest matches first, so a full page can close the cursor immediately.
func operationProbeQuery(f Filter, head int64) (string, []any) {
	query := `SELECT o.id,o.ledger_seq,o.kind,o.source_type,o.source_id,o.created_at,
(o.created_at>=? AND o.created_at<?`
	args := []any{f.From, f.To}
	if f.Kind != "" {
		query += ` AND o.kind=?`
		args = append(args, f.Kind)
	}
	query += operationChannelCondition(f, "o.source_id") + `)
FROM credit_operation_assets p CROSS JOIN credit_operations o ON o.ledger_seq=p.ledger_seq
WHERE p.asset_type=? AND p.ledger_seq<=? ORDER BY p.ledger_seq DESC LIMIT ?`
	return query, append(args, string(f.Asset), head, operationProbeLimit)
}

// Resolve the source through a retained operation. Both ends must refer
// to the selected asset within the detail window. Sort only the siblings of
// that source, never a scan of the site's entire journal in sequence order.
func relatedOperationQuery(f Filter, head, before int64) (string, []any) {
	last := head
	if before > 0 {
		last = min(last, before-1)
	}
	query := `SELECT o.id,o.ledger_seq,o.kind,o.source_type,o.source_id,o.created_at
FROM credit_operations a CROSS JOIN credit_operations o
WHERE a.id=? AND a.created_at>=? AND a.created_at<? AND a.ledger_seq<=?
 AND EXISTS(SELECT 1 FROM credit_operation_assets WHERE ledger_seq=a.ledger_seq AND asset_type=?)
 AND o.source_type=a.source_type AND o.source_id=a.source_id
 AND +o.ledger_seq<=? AND +o.created_at>=? AND +o.created_at<?
 AND EXISTS(SELECT 1 FROM credit_operation_assets WHERE ledger_seq=o.ledger_seq AND asset_type=?)`
	args := []any{f.Related, f.From, f.To, head, string(f.Asset), last, f.From, f.To, string(f.Asset)}
	if f.Kind != "" {
		query += ` AND o.kind=?`
		args = append(args, f.Kind)
	}
	query += operationChannelCondition(f, "o.source_id") + ` ORDER BY +o.ledger_seq DESC LIMIT 101`
	return query, args
}

func readOperationPage(ctx context.Context, tx *sql.Tx, f Filter, head, before int64) ([]operation, error) {
	if f.Related != "" {
		query, args := relatedOperationQuery(f, head, before)
		return queryOperations(ctx, tx, query, args...)
	}
	if before > 0 {
		head = min(head, before-1)
	}
	if head <= 0 || f.From >= f.To {
		return nil, nil
	}
	page, remainingHead, err := readOperationProbe(ctx, tx, f, head)
	if err != nil {
		return nil, err
	}
	if remainingHead == 0 {
		return page, nil
	}
	query, args := operationRangePageQuery(f, remainingHead, operationPageRows-len(page))
	tail, err := queryOperations(ctx, tx, query, args...)
	if err != nil {
		return nil, err
	}
	return append(page, tail...), nil
}

// A nonzero remainingHead includes every sequence the probe did not visit.
// Event times can arrive out of order. The range query must keep the full
// requested date interval even if the last row was outside it.
func readOperationProbe(ctx context.Context, tx *sql.Tx, f Filter, head int64) ([]operation, int64, error) {
	query, args := operationProbeQuery(f, head)
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	page := make([]operation, 0, operationPageRows)
	scanned := 0
	for rows.Next() {
		if err := ctx.Err(); err != nil {
			return nil, 0, err
		}
		var o operation
		var matches bool
		if err := rows.Scan(&o.id, &o.seq, &o.kind, &o.source, &o.sourceID, &o.at, &matches); err != nil {
			return nil, 0, err
		}
		scanned++
		if matches {
			page = append(page, o)
			if len(page) == operationPageRows {
				return page, 0, rows.Close()
			}
		}
		// Continue only when this hit rate can fill a page within the
		// probe budget. Rare kinds and old dates switch after 256 rows.
		sparse := scanned%operationProbeStep == 0 && len(page)*operationProbeLimit < scanned*operationPageRows
		if sparse || scanned == operationProbeLimit {
			return page, o.seq - 1, rows.Close()
		}
	}
	return page, 0, rows.Err()
}

func operationRangePageQuery(f Filter, head int64, limit int) (string, []any) {
	// Select at most one page of sequences from the covering asset index
	// before reading full operations. Unary + keeps SQLite on the
	// chosen date range for sparse filters instead of scanning all old
	// sequence numbers in order to satisfy LIMIT.
	query := `WITH candidates AS MATERIALIZED (
 SELECT p.ledger_seq FROM credit_operation_assets p`
	condition := operationChannelCondition(f, "origin.source_id")
	if condition != "" {
		// For shared duel kinds only the source identifies the game. This
		// must be tested before applying the page limit.
		query += " CROSS JOIN credit_operations origin ON origin.ledger_seq=p.ledger_seq"
	}
	query += " WHERE p.asset_type=? AND p.created_at>=? AND p.created_at<? AND +p.ledger_seq<=?"
	args := []any{string(f.Asset), f.From, f.To, head}
	if f.Kind != "" {
		query += " AND p.kind=?"
		args = append(args, f.Kind)
	}
	query += condition + ` ORDER BY +p.ledger_seq DESC LIMIT ?
), page AS MATERIALIZED (
 SELECT o.id,o.ledger_seq,o.kind,o.source_type,o.source_id,o.created_at
 FROM candidates p CROSS JOIN credit_operations o ON o.ledger_seq=p.ledger_seq
)
SELECT id,ledger_seq,kind,source_type,source_id,created_at FROM page ORDER BY ledger_seq DESC`
	return query, append(args, limit)
}

func queryOperations(ctx context.Context, tx *sql.Tx, query string, args ...any) ([]operation, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	batch := []operation{}
	for rows.Next() {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		var o operation
		if err := rows.Scan(&o.id, &o.seq, &o.kind, &o.source, &o.sourceID, &o.at); err != nil {
			return nil, err
		}
		batch = append(batch, o)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return batch, rows.Close()
}
