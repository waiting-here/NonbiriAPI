package riskaudit

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/managementlog"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
)

// Erase child references first so ordinary retention shares a real row budget
// rather than hiding an unbounded cascade behind a one-row parent deletion.
func cleanupScansTx(ctx context.Context, tx *sql.Tx, now int64, limit int) (CleanupResult, error) {
	var result CleanupResult
	if limit < 1 {
		return result, nil
	}
	var id string
	err := tx.QueryRowContext(ctx, `SELECT id FROM risk_client_scans WHERE expires_at<=? OR reason='permission_changed' ORDER BY expires_at,id LIMIT 1`, now).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return result, nil
	}
	if err != nil {
		return result, err
	}
	queries := []string{
		`DELETE FROM risk_scan_window_sources WHERE (scan_id,request_log_id) IN (SELECT scan_id,request_log_id FROM risk_scan_window_sources WHERE scan_id=? LIMIT ?)`,
		`DELETE FROM risk_scan_result_sources WHERE (scan_id,row_no,request_log_id) IN (SELECT scan_id,row_no,request_log_id FROM risk_scan_result_sources WHERE scan_id=? LIMIT ?)`,
		`DELETE FROM risk_scan_result_users WHERE (scan_id,row_no,user_id) IN (SELECT scan_id,row_no,user_id FROM risk_scan_result_users WHERE scan_id=? LIMIT ?)`,
		`DELETE FROM risk_scan_results WHERE (scan_id,row_no) IN (SELECT r.scan_id,r.row_no FROM risk_scan_results r WHERE r.scan_id=? AND NOT EXISTS (SELECT 1 FROM risk_scan_result_sources s WHERE s.scan_id=r.scan_id AND s.row_no=r.row_no) AND NOT EXISTS (SELECT 1 FROM risk_scan_result_users u WHERE u.scan_id=r.scan_id AND u.row_no=r.row_no) LIMIT ?)`,
		`DELETE FROM risk_client_scan_matches WHERE (scan_id,request_log_id) IN (SELECT scan_id,request_log_id FROM risk_client_scan_matches WHERE scan_id=? LIMIT ?)`,
	}
	for _, query := range queries {
		remaining := limit - result.Processed
		if remaining <= 0 {
			break
		}
		deleted, err := tx.ExecContext(ctx, query, id, remaining)
		if err != nil {
			return result, err
		}
		n, err := deleted.RowsAffected()
		if err != nil {
			return result, err
		}
		result.Deleted += int(n)
		result.Processed += int(n)
	}
	if result.Processed < limit {
		var children bool
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM risk_scan_results WHERE scan_id=? UNION SELECT 1 FROM risk_client_scan_matches WHERE scan_id=?)`, id, id).Scan(&children); err != nil {
			return result, err
		}
		if !children {
			if err = managementlog.StartRelatedCaptureTx(ctx, tx, "risk_scan", id); err != nil {
				return result, err
			}
			if _, err = tx.ExecContext(ctx, `DELETE FROM risk_client_scans WHERE id=?`, id); err != nil {
				return result, err
			}
			if err = managementlog.AppendRelatedTx(ctx, tx, "risk_scan", id, managementlog.Item{Action: "scan", TargetKind: "risk_scan", TargetID: id, Outcome: managementlog.Failed, Code: "expired_or_permission_changed"}, true); err != nil {
				return result, err
			}
			result.Deleted++
			result.Processed++
		}
	}
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM risk_client_scans WHERE expires_at<=? OR reason='permission_changed')`, now).Scan(&result.More)
	return result, err
}

func (r *Repository) CleanupScans(ctx context.Context) (out CleanupResult, resultErr error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	defer func() {
		if resultErr != nil && ctx.Err() != nil {
			resultErr = ctx.Err()
		}
	}()
	// This read is only a scheduling hint. Recheck eligibility inside the
	// transaction before deleting anything.
	now := r.now().Unix()
	var due bool
	if err := r.readDB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM risk_client_scans WHERE expires_at<=? OR reason='permission_changed')`, now).Scan(&due); err != nil {
		return CleanupResult{}, err
	}
	if !due {
		return CleanupResult{}, nil
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return CleanupResult{}, err
	}
	defer tx.Rollback()
	finish := observability.RiskScanStage(ctx, "", "expiry")
	defer func() { finish(resultErr) }()
	result, err := cleanupScansTx(ctx, tx, now, 100)
	if err != nil {
		return result, err
	}
	return result, tx.Commit()
}
